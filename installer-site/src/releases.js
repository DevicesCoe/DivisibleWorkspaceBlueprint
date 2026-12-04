export const manifestName = 'release-manifest.json';

export const runtimeFiles = Object.freeze({
  'DWS_Core.js': 'primary',
  'DWS_Audio.js': 'primary',
  'DWS_Images.js': 'primary',
  'DWS_Node.js': 'node',
});

export function isReleaseTag(tag) {
  return typeof tag === 'string' && /^v?\d+\.\d+\.\d+$/.test(tag);
}

function newestFirst(a, b) {
  return Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
    b.tag.localeCompare(a.tag, 'en', { numeric: true });
}

export function latestInstallableReleases(releases) {
  return releases.filter(({ tag }) => {
    if (!isReleaseTag(tag)) return false;
    const [major, minor] = tag.replace(/^v/, '').split('.').map(Number);
    return major > 0 || minor >= 10;
  }).sort(newestFirst).slice(0, 5);
}

export function isSha256(digest) {
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasRuntimeFiles(files) {
  return Array.isArray(files) && files.length === Object.keys(runtimeFiles).length &&
    Object.keys(runtimeFiles).every((name) => files.filter((file) => file?.name === name).length === 1);
}

export function validateManifest(manifest, tag) {
  if (!isRecord(manifest) || manifest.version !== 1 || manifest.tag !== tag || !isReleaseTag(tag) ||
      !hasRuntimeFiles(manifest.files) || manifest.files.some((file) => file.scope !== runtimeFiles[file.name])) {
    throw new Error('Release ' + tag + ' has an unsupported Blueprint installer manifest.');
  }
  return manifest;
}

function validEntry(entry) {
  if (!isRecord(entry) || !isReleaseTag(entry.tag) || !Number.isFinite(Date.parse(entry.publishedAt)) ||
      !isSha256(entry.manifestSha256) || !hasRuntimeFiles(entry.files)) return false;
  if (entry.prerequisiteRef !== undefined &&
      (typeof entry.prerequisiteRef !== 'string' || !/^[a-f0-9]{40}$/.test(entry.prerequisiteRef))) return false;
  return entry.files.every((file) => file.scope === runtimeFiles[file.name] && isSha256(file.sha256));
}

export function validateCatalog(catalog) {
  if (!isRecord(catalog) || catalog.version !== 1 || typeof catalog.fixture !== 'boolean' ||
      !Array.isArray(catalog.releases) || !catalog.releases.every(validEntry) ||
      new Set(catalog.releases.map((release) => release.tag)).size !== catalog.releases.length) {
    throw new Error('The installer release catalog is invalid.');
  }

  return {
    fixture: catalog.fixture,
    releases: catalog.fixture ? [...catalog.releases].sort(newestFirst) : latestInstallableReleases(catalog.releases),
  };
}

async function requireResponse(url, label, fetchAsset, signal) {
  const response = await fetchAsset(url, { redirect: 'error', signal });
  if (!response.ok) throw new Error('Unable to load ' + label + ' (HTTP ' + response.status + ').');
  return response;
}

export async function fetchCatalog(catalogUrl, { fetchAsset = fetch, signal } = {}) {
  const response = await requireResponse(catalogUrl, 'the release catalog', fetchAsset, signal);
  return validateCatalog(await response.json());
}

export async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Open the installer over HTTPS to verify release assets.');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifyRelease(catalogUrl, release, { fetchAsset = fetch, signal } = {}) {
  if (!validEntry(release)) throw new Error('Select a compatible release from the installer catalog.');

  async function loadVerified(name, expected) {
    const url = new URL(release.tag + '/' + name, catalogUrl);
    const response = await requireResponse(url, name + ' for ' + release.tag, fetchAsset, signal);
    const bytes = await response.arrayBuffer();
    if (await sha256(bytes) !== expected) throw new Error(name + ' failed the integrity check for ' + release.tag + '.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  const manifestSource = await loadVerified(manifestName, release.manifestSha256);
  const manifest = validateManifest(JSON.parse(manifestSource), release.tag);
  const files = await Promise.all(manifest.files.map(async (file) => ({
    ...file,
    source: await loadVerified(file.name, release.files.find((asset) => asset.name === file.name).sha256),
  })));
  if (files.some((file) => !file.source.trim())) throw new Error('Release ' + release.tag + ' contains an empty macro.');
  return { tag: release.tag, prerequisiteRef: release.prerequisiteRef, files };
}
