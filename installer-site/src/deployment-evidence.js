const maxOffset = 65534;

export function logEntries(response) {
  const records = response?.Log?.Line ?? response?.Line ?? response?.Log;
  if (records === undefined && response?.status === 'OK') return [];
  const lines = Array.isArray(records) ? records : [records];
  const entries = [];
  for (const line of lines) {
    const offset = line?.Offset?.Value ?? line?.Offset;
    const message = line?.Message ?? line?.Text ?? line?.Value;
    const source = line?.MacroName ?? line?.Name ?? line?.Source ?? '';
    const level = line?.Level ?? line?.Severity ?? '';
    if ((typeof offset !== 'number' && !/^\d+$/.test(offset ?? '')) ||
        !Number.isSafeInteger(Number(offset)) || Number(offset) < 0 || Number(offset) > maxOffset ||
        typeof message !== 'string') return null;
    entries.push({ offset: Number(offset), message, source: String(source), level: String(level) });
  }
  return entries.sort((a, b) => a.offset - b.offset);
}

export function nextLogOffset(entries) {
  if (!entries) return null;
  const last = entries.at(-1)?.offset ?? -1;
  return last < maxOffset ? last + 1 : null;
}

export function initializationEvidence(entries, offset, node) {
  if (!entries) return 'unavailable';
  const sourceName = node ? 'DWS_Node' : 'DWS_Core';
  const fresh = entries.filter((entry) => entry.offset >= offset);
  const belongs = ({ source, message }) => source.includes(sourceName) || /^DWS:/i.test(message.trim());
  if (fresh.some((entry) => /(?:^|[^a-z])(?:error|fatal|exception)(?:$|[^a-z])/i.test(entry.level) &&
      (belongs(entry) || /runtime/i.test(entry.source)))) return 'failed';
  const start = node ? /starting up as node\b/i : /starting up as primary node\b/i;
  const complete = node ? /split state detected\. re-applying standard configuration/i : /initialization complete/i;
  const launch = fresh.find((entry) => belongs(entry) && start.test(entry.message));
  return launch && fresh.some((entry) => entry.offset >= launch.offset && belongs(entry) && complete.test(entry.message))
    ? 'verified' : 'unavailable';
}

export function savedRoomState(macro) {
  return macro?.active === false
    ? macro.source.match(/(?:^|\n)\s*(?:const STATE\s*=|["']?STATE["']?\s*:)\s*(['"])(Split|Combined(?: All| Node[12])?)\1\s*[,;\r\n}]/)?.[2]
    : undefined;
}

export function roomStateScenarios(threeWay) {
  const split = { name: 'Split', expected: threeWay ? ['Split', 'Split', 'Split'] : ['Split', 'Split'] };
  return threeWay ? [
    { name: 'Combine with Node 1', expected: ['Combined Node1', 'Combined', 'Split'] }, split,
    { name: 'Combine with Node 2', expected: ['Combined Node2', 'Split', 'Combined'] }, split,
    { name: 'Combine all rooms', expected: ['Combined All', 'Combined', 'Combined'] }, split,
  ] : [{ name: 'Combine both rooms', expected: ['Combined Node1', 'Combined'] }, split];
}

export async function observeRoomState(devices, connections) {
  return Promise.all(connections.map(async (session, i) => {
    const [serial, calls, macro, current] = await Promise.all([
      session.readIdentity(), session.readActiveCalls(), session.readMacro('DWS_State'),
      i ? session.readSetting('Standby Control') : session.readSplitWidget(),
    ]);
    if (!serial || serial.replace(/[^a-z0-9]/gi, '').toUpperCase() !== devices[i].serial) return { calls: null };
    const state = savedRoomState(macro);
    const consistent = i ? current === (state === 'Split' ? 'On' : 'Off') : state !== 'Split' || current === 'Split';
    return { calls, state: consistent ? state : undefined };
  }));
}
