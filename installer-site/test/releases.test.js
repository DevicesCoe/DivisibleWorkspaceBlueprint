import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCatalog, packageFixtures, packagePublishedReleases } from '../scripts/release-catalog.mjs';
import { fetchCatalog, manifestName, validateCatalog, verifyRelease } from '../src/releases.js';

const catalogUrl = new URL('https://example.test/blueprint/releases/catalog.json');

function siteResponses(packages, altered = new Map()) {
  const assets = new Map(packages.flatMap(({ tag, assets }) =>
    [...assets].map(([name, bytes]) => [tag + '/' + name, bytes])));
  return async (url, options) => {
    assert.equal(url.origin, catalogUrl.origin);
    assert.equal(options.redirect, 'error');
    const path = url.pathname.replace('/blueprint/releases/', '');
    if (path === 'catalog.json') return Response.json(createCatalog(packages, true));
    const body = altered.has(path) ? altered.get(path) : assets.get(path);
    return body ? new Response(body) : new Response(null, { status: 404 });
  };
}

test('latest fixture is first and an older release verifies every asset under the project path', async () => {
  const fetchAsset = siteResponses(await packageFixtures());
  const catalog = await fetchCatalog(catalogUrl, { fetchAsset });
  assert.equal(catalog.fixture, true);
  assert.deepEqual(catalog.releases.map(({ tag }) => tag), ['v0.0.2', 'v0.0.1']);
  const older = await verifyRelease(catalogUrl, catalog.releases[1], { fetchAsset });
  assert.deepEqual(older.files.map(({ scope }) => scope), ['primary', 'primary', 'primary', 'node']);
  assert.ok(older.files.every(({ source }) => source.includes('test fixture')));
});

test('rejects a missing or altered file and an unsupported manifest', async () => {
  const packages = await packageFixtures();
  const [older] = packages;
  for (const [name, bytes, expectedError] of [
    ['DWS_Node.js', null, /HTTP 404/],
    ['DWS_Node.js', 'Altered', /failed the integrity check/],
    [manifestName, 'Altered', /failed the integrity check/],
  ]) {
    const fetchAsset = siteResponses(packages, new Map([[older.tag + '/' + name, bytes]]));
    await assert.rejects(verifyRelease(catalogUrl, older.entry, { fetchAsset }), expectedError);
  }
  const unsupported = Buffer.from(JSON.stringify({ version: 99, tag: older.tag }));
  const manifestSha256 = createHash('sha256').update(unsupported).digest('hex');
  const fetchAsset = siteResponses(packages, new Map([[older.tag + '/' + manifestName, unsupported]]));
  await assert.rejects(verifyRelease(catalogUrl, { ...older.entry, manifestSha256 }, { fetchAsset }), /unsupported/);
});

test('passes through a valid prerequisite revision only for verified release assets', async () => {
  const packages = await packageFixtures();
  const [release] = packages;
  const fetchAsset = siteResponses(packages);
  const prerequisiteRef = '699ef83ba13dc88f13eaf4e062f1d880d9a412c9';
  const verified = await verifyRelease(catalogUrl, { ...release.entry, prerequisiteRef }, { fetchAsset });
  assert.equal(verified.prerequisiteRef, prerequisiteRef);
  await assert.rejects(verifyRelease(catalogUrl, { ...release.entry, prerequisiteRef: '../main' }, { fetchAsset }), /compatible release/);
});

test('packages only the five newest compatible stable releases from 0.10 onward and keeps GitHub tokens off redirects', async () => {
  const [release] = await packageFixtures();
  const contents = new Map();
  const downloads = new Set();
  const tags = ['0.10.1', 'v0.10.3', '0.10.2', '0.10.4', '0.10.5', '0.11.0', '1.0.0', '0.9.9'];
  const listings = tags.map((tag, index) => ({
    tag_name: tag, draft: false, prerelease: false,
    published_at: '2026-01-0' + (index + 1) + 'T00:00:00Z',
    assets: [...release.assets].map(([name, fixture]) => {
      const id = contents.size + 1;
      const bytes = name === manifestName ? Buffer.from(JSON.stringify({ ...JSON.parse(fixture), tag })) : fixture;
      contents.set(id, { tag, bytes });
      return { id, name, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
    }),
  }));
  const fetchAsset = async (url, options) => {
    if (url.hostname === 'assets.example.test') {
      assert.equal(options.headers, undefined);
      const { tag, bytes } = contents.get(Number(url.pathname.slice(1)));
      downloads.add(tag);
      return new Response(bytes);
    }
    assert.equal(url.hostname, 'api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    if (url.pathname.endsWith('/releases')) {
      return Response.json([
        { ...listings[0], tag_name: '2.0.0', prerelease: true },
        { ...listings[0], tag_name: '2.1.0', draft: true },
        { ...listings[0], tag_name: '2.2.0', assets: [] },
        ...listings,
      ]);
    }
    return Response.redirect('https://assets.example.test/' + url.pathname.split('/').at(-1));
  };
  const packaged = await packagePublishedReleases('owner/repo', { token: 'fixture-token', fetchAsset });
  const expected = ['1.0.0', '0.11.0', '0.10.5', '0.10.4', '0.10.2'];
  assert.deepEqual(createCatalog(packaged, false).releases.map(({ tag }) => tag), expected);
  assert.deepEqual([...downloads], expected);
  listings[6].assets[1].digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(packagePublishedReleases('owner/repo', { token: 'fixture-token', fetchAsset }), /GitHub integrity check/);
});

test('an older populated catalog still exposes at most five compatible versions', async () => {
  const [release] = await packageFixtures();
  const tags = ['0.10.1', '0.9.9', '0.10.6', '0.10.5', '0.10.4', '0.10.3', '0.10.2'];
  const releases = tags.map((tag) => ({ ...release.entry, tag }));
  const catalog = validateCatalog({ version: 1, fixture: false, releases });
  assert.deepEqual(catalog.releases.map(({ tag }) => tag), ['0.10.6', '0.10.5', '0.10.4', '0.10.3', '0.10.2']);
});

test('no publisher configured produces an empty production catalog without a request', async () => {
  const packages = await packagePublishedReleases(undefined, {
    fetchAsset: () => assert.fail('Unconfigured builds do not contact GitHub'),
  });
  assert.deepEqual(createCatalog(packages, false), { version: 1, fixture: false, releases: [] });
});

test('pinned official releases reject altered sources without passing GitHub credentials to source downloads', async () => {
  const requests = [];
  const fetchAsset = async (url, options) => {
    requests.push(url.hostname);
    if (url.hostname === 'api.github.com') {
      return Response.json([{
        tag_name: '0.10.3', draft: false, prerelease: false, published_at: '2026-01-01', assets: [],
      }]);
    }
    assert.equal(url.hostname, 'raw.githubusercontent.com');
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'error');
    assert.match(url.pathname, /\/545004fedece7cadb2c824f38d081e13c565a339\/macros\//);
    return new Response('// Modified source');
  };
  await assert.rejects(packagePublishedReleases('DevicesCoe/DivisibleWorkspaceBlueprint', {
    token: 'fixture-token', fetchAsset,
  }), /pinned SHA-256 check/);
  assert.deepEqual(requests, ['api.github.com', 'raw.githubusercontent.com']);
});
