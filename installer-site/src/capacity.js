const activeLimit = 10;
const byteLimit = 2 * 1024 * 1024;
const encoder = new TextEncoder();

function macroName(file) {
  return file.replace(/\.js$/i, '');
}

export async function checkMacroCapacity(session, inventory, planned) {
  const unavailable = {
    state: 'unavailable',
    message: 'Complete macro inventory and source could not be verified. Check the macro editor and retry.',
  };
  if (!Array.isArray(inventory) || !Array.isArray(planned)) return unavailable;

  const existing = new Map();
  for (const { name, active } of inventory) {
    if (!name || typeof active !== 'boolean' || existing.has(macroName(name))) return unavailable;
    existing.set(macroName(name), { name, active });
  }
  const replacements = new Map();
  for (const { name, active, content } of planned) {
    if (!name || typeof active !== 'boolean' || typeof content !== 'string' ||
        replacements.has(macroName(name))) return unavailable;
    replacements.set(macroName(name), { name: macroName(name), active, source: content });
  }

  let totalBytes = 0;
  let storedCount = 0;
  const activeNames = [];
  function include({ name, active, source }) {
    // The gauge totals Macro.Get source against 2048 KiB. UTF-8 also accounts for non-ASCII source.
    totalBytes += encoder.encode(source).byteLength;
    storedCount += 1;
    if (active) activeNames.push(name);
  }

  for (const [key, macro] of existing) {
    const saved = await session.readMacro(macro.name);
    if (typeof saved?.source !== 'string' || saved.active !== macro.active) return unavailable;
    if (!replacements.has(key)) include({ ...macro, source: saved.source });
  }
  for (const macro of replacements.values()) include(macro);

  const failures = [];
  if (activeNames.length > activeLimit) failures.push('Consolidate active macros to stay within 10 per Codec.');
  if (totalBytes > byteLimit) failures.push('Reduce stored macro source to stay within 2 MiB per Codec.');
  const activeCount = activeNames.length;
  return {
    state: failures.length ? 'failed' : 'verified',
    activeCount, activeNames, storedCount, totalBytes,
    message: [
      activeCount + ' of ' + activeLimit + ' active · ' + (totalBytes / 1024).toFixed(1) + ' of 2048 KiB stored.',
      ...failures,
    ].join(' '),
  };
}
