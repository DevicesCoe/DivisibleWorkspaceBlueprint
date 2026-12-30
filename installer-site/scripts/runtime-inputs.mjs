import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { localPackageRevision, readPackage, runtimeSnapshot } from '../src/macro-source.js';

export const validationTemplate = readFileSync(new URL('../../macros/DWS_Validation.js', import.meta.url), 'utf8');

/**
 * @param {URL} [directory] Macros directory for the installer checkout.
 * @returns {Promise<object>} Verified package and revision.
 */
export async function readRuntime(directory = new URL('../../macros/', import.meta.url)) {
  const snapshot = await readPackage(name => readFile(new URL(name, directory)));
  const revision = await localPackageRevision(snapshot);
  runtimeSnapshot(snapshot, revision);
  return { ...snapshot, revision };
}
