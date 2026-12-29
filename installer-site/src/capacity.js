const activeLimit = 10;
export const codecMacroByteLimit = 2 * 1024 * 1024;
const encoder = new TextEncoder();

function macroName(file) {
  return file.replace(/\.js$/i, '');
}

/**
 * Check one non-overlapping storage phase in actual save order. Entries stay
 * inactive during staging, so the active peak is at either endpoint.
 * @param {object} session Codec macro reader.
 * @param {object[]} inventory Saved names and active flags.
 * @param {object[]} planned Ordered writes with final active flags.
 * @param {number} [resultBytes] UTF-8 storage reserved for a temporary result.
 * @returns {Promise<object>} Peak and final usage, or an unavailable result.
 */
export async function checkMacroCapacity(session, inventory, planned, resultBytes = 0) {
  const unavailable = {
    state: 'unavailable',
    message: 'Complete macro inventory and source could not be verified. Check the macro editor and retry.',
  };
  if (!Array.isArray(inventory) || !Array.isArray(planned)) return unavailable;

  const existing = new Map();
  for (const { name, active } of inventory) {
    if (typeof name !== 'string' || !name || typeof active !== 'boolean' || existing.has(macroName(name))) return unavailable;
    existing.set(macroName(name), { name, active });
  }
  const replacements = new Map();
  for (const { name, active, content } of planned) {
    if (typeof name !== 'string' || !name || typeof active !== 'boolean' || typeof content !== 'string' ||
        replacements.has(macroName(name))) return unavailable;
    replacements.set(macroName(name), { name: macroName(name), active, source: content });
  }

  let totalBytes = 0;
  let initialActive = 0;
  const activeNames = [];
  for (const [key, macro] of existing) {
    const saved = await session.readMacro(macro.name);
    if (typeof saved?.source !== 'string' || saved.active !== macro.active) return unavailable;
    macro.bytes = encoder.encode(saved.source).byteLength;
    totalBytes += macro.bytes;
    if (macro.active) {
      initialActive++;
      if (!replacements.has(key)) activeNames.push(macro.name);
    }
  }
  let peakBytes = totalBytes;
  let storedCount = existing.size;
  for (const { name, source, active } of replacements.values()) {
    const previous = existing.get(name);
    if (!previous) storedCount++;
    totalBytes += encoder.encode(source).byteLength - (previous?.bytes ?? 0);
    peakBytes = Math.max(peakBytes, totalBytes + resultBytes);
    if (active) activeNames.push(name);
  }
  const peakActive = Math.max(initialActive, activeNames.length);

  const failures = [];
  if (peakActive > activeLimit) failures.push('Consolidate active macros to stay within 10 per Codec.');
  if (peakBytes > codecMacroByteLimit) failures.push('Reduce stored macro source to stay within 2 MiB per Codec.');
  const activeCount = activeNames.length;
  return {
    state: failures.length ? 'failed' : 'verified',
    activeCount, activeNames, storedCount, totalBytes, peakActive, peakBytes,
    message: [
      peakActive + ' of ' + activeLimit + ' active · ' + (peakBytes / 1024).toFixed(1) + ' of 2048 KiB stored.',
      ...failures,
    ].join(' '),
  };
}
