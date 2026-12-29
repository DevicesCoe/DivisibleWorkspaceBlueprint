import { stateRecord } from './deployment-evidence.js';
import { validRuntime } from './macro-source.js';

/** Match the line endings and trailing whitespace accepted during staging. */
export async function fingerprint(source) {
  const bytes = new TextEncoder().encode(source.replace(/\r\n/g, '\n').trimEnd());
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
}

/** Retain only role declarations and source fingerprints for subsequent reads. */
export async function installedPackage(macroFiles) {
  if (!validRuntime(macroFiles)) throw Error('Invalid runtime package.');
  const { manifest } = macroFiles[0];
  const files = {};
  for (const file of macroFiles) files[file.name.slice(0, -3)] = await fingerprint(file.source);
  const roles = {};
  for (const role of ['primary', 'node']) {
    const modules = manifest.files.filter(file => file.role === role || file.role === 'shared');
    roles[role] = {
      entry: modules.find(file => file.entry).name,
      modules: modules.map(file => file.name),
      generated: [...manifest.generated[role]],
    };
  }
  return { files, roles };
}

/** Compare the complete Blueprint subset, including inactive and wrong-role files. */
export function matchesInventory(macros, { entry, modules, generated }) {
  const expected = new Set([...modules, ...generated]);
  for (const { name, active } of macros) {
    if (!/^DWS_/i.test(name)) continue;
    if (!expected.delete(name) || active !== (name === entry)) return false;
  }
  return !expected.size;
}

/** Compare installation fields separately from mutable workspace state. */
export async function generatedFingerprint(name, macro) {
  if (macro?.active !== false || typeof macro.source !== 'string') return;
  if (name === 'DWS_Config') return fingerprint(macro.source);
  const saved = stateRecord(macro);
  if (!saved) return;
  return fingerprint(JSON.stringify(Object.entries(saved.settings)));
}

/** Take the baseline from this codec's actual plan, including its own Navigator assignments. */
export async function generatedFingerprints(macros) {
  const result = {};
  for (const { name, content, active } of macros) {
    if (!['DWS_Config.js', 'DWS_State.js'].includes(name)) continue;
    const id = name.slice(0, -3);
    result[id] = await generatedFingerprint(id, { source: content, active });
    if (!result[id]) throw Error('Invalid generated record.');
  }
  return result;
}
