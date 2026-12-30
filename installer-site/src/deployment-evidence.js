import { parse } from 'acorn';

const maxOffset = 65534;

function logNumber(value) {
  const raw = value?.Value ?? value;
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= 0 && number <= maxOffset ? number : null;
}

export function logEntries(response) {
  const paged = response?.Offset !== undefined;
  const records = paged ? response.Line : response?.Log?.Line ?? response?.Line ?? response?.Log;
  const lines = records === undefined ? [] : Array.isArray(records) ? records : [records];
  let first, firstId;
  if (paged) {
    // The Webex response carries one next offset for the entire page.
    // Validate line order separately so a repeated page keeps its old offsets.
    const end = logNumber(response.Offset);
    if (response.Log !== undefined || (response.status !== undefined && response.status !== 'OK')) return null;
    if (end === null || end < lines.length) return null;
    if (!lines.length) return end === 0 ? [] : null;
    first = end - lines.length;
    firstId = logNumber(lines[0]?.id);
    if (firstId !== 1 && firstId !== first + 1) return null;
  } else if (records === undefined && response?.status !== 'OK') return null;

  const entries = [];
  for (const [index, line] of lines.entries()) {
    if (paged && (line?.Offset !== undefined || logNumber(line?.id) !== firstId + index)) return null;
    const offset = paged ? first + index : logNumber(line?.Offset);
    const message = line?.Message ?? line?.Text ?? line?.Value;
    const source = paged ? line?.Macro : line?.MacroName ?? line?.Name ?? line?.Source ?? '';
    const level = line?.Level ?? line?.Severity ?? '';
    if (offset === null || typeof message !== 'string') return null;
    entries.push({ offset, message, source: typeof source === 'string' ? source : '', level: String(level) });
  }
  return entries.sort((a, b) => a.offset - b.offset);
}

export function nextLogOffset(entries) {
  if (!entries) return null;
  const last = entries.at(-1)?.offset ?? -1;
  return last < maxOffset ? last + 1 : null;
}

export function startupEvidence(entries, offset, node) {
  const sourceName = node ? 'DWS_Node' : 'DWS_Core';
  const start = node ? 'DWS: Starting up as Node.' : 'DWS: Starting up as Primary Node.';
  const ready = node ? 'DWS: Node startup readiness verified.' : 'DWS: Primary startup readiness verified.';
  // A newer start invalidates completion from an earlier runtime in the same window.
  const fresh = (entries ?? []).filter(line => line.source === sourceName && line.offset >= offset);
  const latest = fresh.findLastIndex(line => line.message.trim() === start);
  const complete = latest >= 0 && fresh.slice(latest + 1).some(line =>
    line.offset > fresh[latest].offset && line.message.trim() === ready);
  return [{ message: start, verified: latest >= 0 }, { message: ready, verified: complete }];
}

// Read only the literal records emitted by the installer or the runtime. Never
// evaluate device code, or accept a Split label embedded in a pending record.
function literal(node) {
  if (node.type === 'Literal' && !node.regex && !node.bigint) return node.value;
  if (node.type === 'Identifier' && node.name === 'undefined') return undefined;
  if (node.type === 'ArrayExpression') return node.elements.map(literal);
  if (node.type === 'ObjectExpression') return record(node, new Map());
  throw Error('Invalid state value.');
}

function record(node, bindings) {
  const values = Object.create(null);
  for (const property of node.properties) {
    const { key, value, shorthand } = property;
    const name = key.type === 'Identifier' ? key.name : key.value;
    if (property.computed || property.kind !== 'init' || typeof name !== 'string' || Object.hasOwn(values, name) ||
        (shorthand && !bindings.has(name))) throw Error('Invalid state field.');
    values[name] = shorthand ? bindings.get(name) : literal(value);
  }
  return values;
}

/** Decode the current state and the installation fields that survive transitions. */
export function stateRecord(macro) {
  if (macro?.active !== false || typeof macro.source !== 'string') return;
  try {
    const { body } = parse(macro.source, { sourceType: 'module', ecmaVersion: 'latest' });
    const last = body.pop();
    if (last?.type !== 'ExportDefaultDeclaration' || last.declaration.type !== 'ObjectExpression') return;
    const bindings = new Map();
    for (const item of body) {
      if (item.type !== 'VariableDeclaration' || item.kind !== 'const' || item.declarations.length !== 1) return;
      const { id, init } = item.declarations[0];
      if (id.type !== 'Identifier' || id.name === 'undefined') return;
      bindings.set(id.name, literal(init));
    }
    const values = record(last.declaration, bindings);
    if ([...bindings.keys()].some(name => !Object.hasOwn(values, name) || values[name] !== bindings.get(name))) return;
    const { STATE, PENDING, LAST_PRIMARY, LAST_OPERATION, BUSY_OPERATION, CAPTURED_OPERATION, SPLIT_SETTINGS, ...settings } = values;
    if (PENDING !== undefined || BUSY_OPERATION !== undefined || CAPTURED_OPERATION !== undefined ||
        (STATE === 'Split' && SPLIT_SETTINGS !== undefined)) return;
    const node = Object.hasOwn(settings, 'VERSION');
    if (node) {
      if (!['Split', 'Combined'].includes(STATE) || LAST_PRIMARY !== undefined ||
          Object.values(settings).some(value => value !== undefined && typeof value !== 'string')) return;
    } else if (!['Split', 'Combined Node1', 'Combined Node2', 'Combined All'].includes(STATE) ||
        LAST_OPERATION !== undefined || SPLIT_SETTINGS !== undefined || Object.keys(settings).length) return;
    if (LAST_PRIMARY !== undefined && (LAST_PRIMARY?.target !== STATE || LAST_PRIMARY.finalizing !== true)) return;
    if (LAST_OPERATION !== undefined && (typeof LAST_OPERATION !== 'string' ||
        !/^(Combine|Split):\d{1,16}_\d{1,10}_\d{1,10}_[12]:\d{1,16}_\d{1,10}$/.test(LAST_OPERATION) ||
        LAST_OPERATION.startsWith('Split:') !== (STATE === 'Split'))) return;
    return { state: STATE, settings };
  } catch {
    return undefined;
  }
}

export function savedRoomState(macro) {
  return stateRecord(macro)?.state;
}

export function roomStateScenarios(threeWay) {
  const split = { name: 'Split', expected: threeWay ? ['Split', 'Split', 'Split'] : ['Split', 'Split'] };
  return threeWay ? [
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
