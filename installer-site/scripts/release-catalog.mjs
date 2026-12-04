import { createHash } from 'node:crypto';
import { isReleaseTag, isSha256, manifestName, runtimeFiles, validateCatalog, validateManifest } from '../src/releases.js';

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function githubUrl(repository, path) {
  return new URL('https://api.github.com/repos/' + repository + '/' + path);
}

async function githubRequest(url, { token, type, fetchAsset, signal }) {
  const response = await fetchAsset(url, {
    headers: {
      Accept: type,
      'User-Agent': 'divisible-workspace-installer',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    redirect: 'manual',
    signal,
  });
  if (type === 'application/octet-stream' && [301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    if (!location) throw new Error('GitHub returned an asset redirect without a download location.');
    const download = new URL(location, url);
    if (download.protocol !== 'https:' || download.username || download.password) {
      throw new Error('GitHub returned an invalid asset download location.');
    }
    return fetchAsset(download, { redirect: 'error', signal });
  }
  return response;
}

async function releasePages(repository, options) {
  const releases = [];
  for (let page = 1; ; page += 1) {
    const url = githubUrl(repository, 'releases?per_page=100&page=' + page);
    const response = await githubRequest(url, { ...options, type: 'application/vnd.github+json' });
    if (!response.ok) throw new Error('Unable to list releases for ' + repository + ' (HTTP ' + response.status + ').');
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid release list.');
    releases.push(...batch);
    if (!/rel="next"/.test(response.headers.get('link') ?? '')) return releases;
  }
}

async function downloadAsset(repository, release, name, options) {
  const matches = release.assets.filter((candidate) => candidate?.name === name);
  const asset = matches[0];
  const expected = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  if (matches.length !== 1 || !Number.isSafeInteger(asset.id) || !isSha256(expected)) {
    throw new Error('Release ' + release.tag_name + ' must contain one ' + name + ' asset with a GitHub SHA-256 digest.');
  }
  const response = await githubRequest(githubUrl(repository, 'releases/assets/' + asset.id), {
    ...options,
    type: 'application/octet-stream',
  });
  if (!response.ok) throw new Error('Unable to download ' + name + ' for ' + release.tag_name + ' (HTTP ' + response.status + ').');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== expected) throw new Error(name + ' failed the GitHub integrity check for ' + release.tag_name + '.');
  return bytes;
}

async function packageRelease(tag, publishedAt, loadAsset) {
  const manifestBytes = await loadAsset(manifestName);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const manifest = validateManifest(JSON.parse(utf8.decode(manifestBytes)), tag);
  const assets = new Map([[manifestName, manifestBytes]]);
  for (const file of manifest.files) {
    const source = await loadAsset(file.name);
    if (!utf8.decode(source).trim()) throw new Error(file.name + ' is empty in release ' + tag + '.');
    assets.set(file.name, source);
  }
  return {
    tag,
    assets,
    entry: {
      tag,
      publishedAt,
      manifestSha256: digest(manifestBytes),
      files: manifest.files.map((file) => ({ ...file, sha256: digest(assets.get(file.name)) })),
    },
  };
}

export async function packagePublishedReleases(repository, {
  token = '',
  fetchAsset = fetch,
  signal = AbortSignal.timeout(120_000),
} = {}) {
  if (!repository) return [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || repository.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error('Set DWS_RELEASE_REPO to the agreed GitHub owner/repository.');
  }

  const options = { token, fetchAsset, signal };
  const releases = await releasePages(repository, options);
  const stable = releases.filter((release) =>
    release?.draft === false && release.prerelease === false && isReleaseTag(release.tag_name) &&
    typeof release.published_at === 'string' && Number.isFinite(Date.parse(release.published_at)) &&
    Array.isArray(release.assets) && release.assets.some((asset) => asset?.name === manifestName));
  if (!stable.length) throw new Error('No compatible published stable installer releases found in ' + repository + '.');

  const packaged = [];
  for (const release of stable) {
    packaged.push(await packageRelease(
      release.tag_name, release.published_at, (name) => downloadAsset(repository, release, name, options),
    ));
  }
  return packaged;
}

export async function packageFixtures() {
  const files = Object.entries(runtimeFiles).map(([name, scope]) => ({ name, scope }));
  return Promise.all(['v0.0.1', 'v0.0.2'].map((tag, index) =>
    packageRelease(tag, '2026-01-0' + (index + 1) + 'T00:00:00Z', (name) => Buffer.from(name === manifestName
      ? JSON.stringify({ version: 1, tag, files })
      : '// Installer test fixture. Contains no RoomOS macro code.\n')),
  ));
}

export function createCatalog(packaged, fixture) {
  const catalog = validateCatalog({ version: 1, fixture, releases: packaged.map((release) => release.entry) });
  return { version: 1, ...catalog };
}
