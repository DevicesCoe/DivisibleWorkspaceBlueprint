import { createHash } from 'node:crypto';
import { isSha256, latestInstallableReleases, manifestName, runtimeFiles, validateCatalog, validateManifest } from '../src/releases.js';

export const upstreamPublisher = 'DevicesCoe/DivisibleWorkspaceBlueprint';
// These stable releases predate installer assets. Each uses the four reviewed runtime files from its published tag.
const pinnedSourceReleases = {
  '0.10.3': {
    commit: '545004fedece7cadb2c824f38d081e13c565a339',
    images: '00b0d63c7afc27dc0f5de12c6cacc3a27f52835d8dc4dd813514e55fbaa56bee',
  },
  '0.10.2': {
    commit: '0c1564f2d51b381b2153d396c75874b4ea7344b7',
    images: 'a82d21a7ad0e792f7ceb1605d7a1ef1b24f7f33d0759647712f9fe94ac87ffb3',
  },
  '0.10.1': {
    commit: '699ef83ba13dc88f13eaf4e062f1d880d9a412c9',
    core: 'a865ab6c35d1126c0d9f5216fe0601142247adde55bce883e138bf06a148041b',
    images: 'ba081cc2ad830fa5082c1e580c6f4f69f3a79799fda602a2701588b3a65deaf9',
  },
};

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

async function packagePinnedRelease(release, pinned, { fetchAsset, signal }) {
  const files = Object.entries(runtimeFiles).map(([name, scope]) => ({ name, scope }));
  const expected = {
    'DWS_Core.js': pinned.core ?? 'acb47f24bab359ebaef14d001fc18f1223dd097f39b475b3cd4aec6a46f90c45',
    'DWS_Audio.js': 'a8829f70cb3d26a60d7f6540ef4d432dcaea918ac3556723aefbdcfbf745771e',
    'DWS_Images.js': pinned.images,
    'DWS_Node.js': 'da09523a2676c1f2d8be4e45c5c2f823a94c0ae9e71180f8c8b0573202aa7de9',
  };
  const tag = release.tag_name;
  const packaged = await packageRelease(tag, release.published_at, async (name) => {
    if (name === manifestName) return Buffer.from(JSON.stringify({ version: 1, tag, files }));
    const url = new URL('https://raw.githubusercontent.com/' + upstreamPublisher + '/' + pinned.commit + '/macros/' + name);
    const response = await fetchAsset(url, { redirect: 'error', signal });
    if (!response.ok) throw new Error('Unable to load ' + name + ' from the pinned source for ' + tag + '.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== expected[name]) throw new Error(name + ' failed the pinned SHA-256 check for ' + tag + '.');
    return bytes;
  });
  packaged.entry.prerequisiteRef = pinned.commit;
  return packaged;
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
    release?.draft === false && release.prerelease === false &&
    typeof release.published_at === 'string' && Number.isFinite(Date.parse(release.published_at)) &&
    Array.isArray(release.assets)).map((release) => ({
    tag: release.tag_name,
    publishedAt: release.published_at,
    release,
    hasManifest: release.assets.some((asset) => asset?.name === manifestName),
    pinned: repository === upstreamPublisher && Object.hasOwn(pinnedSourceReleases, release.tag_name)
      ? pinnedSourceReleases[release.tag_name] : undefined,
  })).filter(({ hasManifest, pinned }) => hasManifest || pinned);

  const packaged = [];
  for (const { release, hasManifest, pinned } of latestInstallableReleases(stable)) {
    if (hasManifest) {
      packaged.push(await packageRelease(
        release.tag_name, release.published_at, (name) => downloadAsset(repository, release, name, options),
      ));
    } else {
      packaged.push(await packagePinnedRelease(release, pinned, options));
    }
  }
  if (!packaged.length) throw new Error('No compatible published stable installer releases found in ' + repository + '.');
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
