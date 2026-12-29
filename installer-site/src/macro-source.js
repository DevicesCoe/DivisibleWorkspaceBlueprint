import { releaseFiles, validatePackage } from './runtime-package.js';

const repository = 'DevicesCoe/DivisibleWorkspaceBlueprint';
const mainRevision = /^[a-f0-9]{40}$/;
const localRevision = /^local-[a-f0-9]{64}$/;

// Cache validation only for immutable loader results. Retain the manifest
// across partial downloads of the same commit.
const verified = new WeakSet();
const pendingManifest = new WeakMap();

/** @param {object[]} files Candidate runtime. @returns {boolean} */
export function validRuntime(files) {
  if (verified.has(files)) return true;
  try {
    validatePackage(files);
    return true;
  } catch {
    return false;
  }
}

/** @param {object} value Parsed package data. @returns {object} Immutable snapshot. */
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Validate the required manifest before reading any source from the same directory.
 * @param {Function} read Returns UTF-8 bytes for the requested filename.
 * @param {object} [cache] Manifest for retries at the same pinned commit.
 * @returns {Promise<object>} Manifest text and decoded sources, with no generated data.
 */
export async function readPackage(read, cache) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const manifestText = cache?.manifestText ?? decoder.decode(await read('manifest.json'));
  const inventory = releaseFiles(JSON.parse(manifestText));
  if (cache) cache.manifestText = manifestText;
  const files = await Promise.all(inventory.map(async ({ file: name, role: scope }) => {
    const source = decoder.decode(await read(name));
    if (!source.trim() || /^\s*</.test(source)) throw Error('Unable to load ' + name + ' from the runtime package.');
    return { name, scope, source };
  }));
  return { manifestText, files };
}

/**
 * Hash the checkout or download, including the exact manifest text.
 * @param {object} snapshot
 * @returns {Promise<string>} Content identity shared by the development server and hosted build.
 */
export async function localPackageRevision({ manifestText, files }) {
  const bytes = new TextEncoder().encode(JSON.stringify({ manifestText, files }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'local-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{manifestText: string, files: object[]}} snapshot Decoded sources from one location.
 * @param {string} revision Pinned commit or local package digest.
 * @returns {object[]} Validated, immutable files sharing the same manifest.
 */
export function runtimeSnapshot({ manifestText, files }, revision) {
  const manifest = JSON.parse(manifestText);
  const runtime = files.map(file => {
    if (Object.keys(file).length !== 3 || !['name', 'scope', 'source'].every(key => Object.hasOwn(file, key))) {
      throw Error('Invalid Blueprint runtime file.');
    }
    return { ...file, revision, manifest };
  });
  validatePackage(runtime);
  freeze(runtime);
  verified.add(runtime);
  return runtime;
}

/**
 * @param {object} run Current Deployment session.
 * @param {RegExp} pattern Expected revision format for this source.
 * @returns {object[]} Previously verified package, never reconstructed from mutable input.
 */
function savedRuntime(run, pattern) {
  if (!pattern.test(run.revision) || !verified.has(run.files) || run.files[0].revision !== run.revision) {
    throw new Error('Check the saved runtime revision.');
  }
  return run.files;
}

/**
 * @param {AbortSignal} [signal]
 * @param {object} [run] Retains the verified local snapshot for retries.
 * @returns {Promise<object[]>} Files from the same-origin installer endpoint.
 */
export async function loadLocalMacros(signal, run = {}) {
  signal?.throwIfAborted();
  if (run.files) return savedRuntime(run, localRevision);
  const timeout = AbortSignal.timeout(20_000);
  try {
    const response = await fetch('/__local/macros', {
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error();
    const snapshot = await response.json();
    const revision = await localPackageRevision(snapshot);
    if (snapshot.revision !== revision || (run.revision && run.revision !== revision)) throw new Error();
    signal?.throwIfAborted();
    const files = runtimeSnapshot(snapshot, revision);
    run.revision = revision;
    run.files = files;
    return files;
  } catch {
    signal?.throwIfAborted();
    throw new Error('Unable to load the local runtime macros. Check the macros folder and retry.');
  }
}

/**
 * @param {AbortSignal} [signal]
 * @param {object} [run] Retains the pinned commit even on partial download.
 * @returns {Promise<object[]>} Verified sources from one GitHub commit.
 */
export async function loadMainMacros(signal, run = {}) {
  signal?.throwIfAborted();
  if (run.files) return savedRuntime(run, mainRevision);
  const timeout = AbortSignal.timeout(20_000);
  const options = { cache: 'no-cache', credentials: 'omit', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  let pending = pendingManifest.get(run);
  if (run.revision !== pending?.revision) throw Error('Check the saved runtime revision.');
  if (!pending) {
    try {
      // An open official installer must keep loading its own release after main advances.
      let revision = import.meta.env?.BLUEPRINT_BUILD_SHA;
      if (import.meta.env?.MODE !== 'official') {
        const response = await fetch('https://api.github.com/repos/' + repository + '/commits/main', options);
        revision = response.ok && (await response.json()).sha;
      }
      if (typeof revision !== 'string' || !mainRevision.test(revision)) throw new Error();
      pending = { revision };
      pendingManifest.set(run, pending);
      run.revision = revision;
    } catch {
      signal?.throwIfAborted();
      throw new Error('Unable to resolve the Blueprint’s main branch. Check your GitHub connection and retry.');
    }
  }
  const { revision } = pending;
  const base = 'https://raw.githubusercontent.com/' + repository + '/' + revision + '/macros/';
  const snapshot = await readPackage(async name => {
    try {
      const response = await fetch(base + name, options);
      if (!response.ok) throw new Error();
      return await response.arrayBuffer();
    } catch {
      signal?.throwIfAborted();
      throw new Error('Unable to load ' + name + ' from the Blueprint’s main branch. Check your GitHub connection and retry.');
    }
  }, pending);
  if (import.meta.env?.PROD && await localPackageRevision(snapshot) !== import.meta.env.BLUEPRINT_PACKAGE_REVISION) {
    throw Error('The runtime macros do not match this installer. Reload the installer and start again.');
  }
  signal?.throwIfAborted();
  run.files = runtimeSnapshot(snapshot, revision);
  pendingManifest.delete(run);
  return run.files;
}
