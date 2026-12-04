import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCatalog, packageFixtures, packagePublishedReleases } from '../scripts/release-catalog.mjs';
import { fetchCatalog, manifestName, verifyRelease } from '../src/releases.js';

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

test('packages only compatible stable release assets and keeps the GitHub token off download redirects', async () => {
  const [release] = await packageFixtures();
  const contents = [...release.assets];
  const listing = {
    tag_name: release.tag,
    draft: false,
    prerelease: false,
    published_at: release.entry.publishedAt,
    assets: contents.map(([name, bytes], index) => ({
      id: index + 1,
      name,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    })),
  };
  const fetchAsset = async (url, options) => {
    if (url.hostname === 'assets.example.test') {
      assert.equal(options.headers, undefined);
      return new Response(contents[Number(url.pathname.slice(1)) - 1][1]);
    }
    assert.equal(url.hostname, 'api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    if (url.pathname.endsWith('/releases')) {
      return Response.json([
        { ...listing, tag_name: 'v0.0.9', prerelease: true },
        { ...listing, tag_name: 'v0.0.8', draft: true },
        { ...listing, tag_name: 'v0.0.7', assets: [] },
        listing,
      ]);
    }
    return Response.redirect('https://assets.example.test/' + url.pathname.split('/').at(-1));
  };
  const packaged = await packagePublishedReleases('owner/repo', { token: 'fixture-token', fetchAsset });
  assert.deepEqual(createCatalog(packaged, false).releases, [release.entry]);
  listing.assets[1].digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(packagePublishedReleases('owner/repo', { token: 'fixture-token', fetchAsset }), /GitHub integrity check/);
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
