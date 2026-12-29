import { catalystReadPaths, catalystRestconfBase, catalystSavePath, inspectCatalyst, persistCatalyst } from '../catalyst.js';
import { checkMacroCapacity } from '../capacity.js';
import { basicToken, macroDetails, macroInventory, normalizeHost, normalizeSerial } from '../device.js';
import { codecHttpSettings } from './api.js';

export const validationCommands = Object.freeze([
  'Macros.Macro.Get', 'Macros.Macro.Save', 'Macros.Macro.Activate', 'Macros.Macro.Deactivate',
  'Macros.Macro.Remove', 'Macros.Runtime.Restart', 'Message.Send',
]);
export const validationName = /^DWS_Validate_[a-f0-9]{32}$/;
const serialPath = '/getxml?location=Status/SystemUnit/Hardware/Module/SerialNumber';
const jobPrefix = '\nstart(';
const jobSuffix = ").catch(() => console.warn('DWS validation unavailable.'));";
const failure = 'The Codec did not confirm the command.';

export function validationSource(template, { name, expires, pads, manualAudio }, hosts, save) {
  if (!template || typeof name !== 'string' || !validationName.test(name) || !Number.isSafeInteger(expires) ||
      hosts.length > 2 || (hosts.length && save) || !Array.isArray(pads) ||
      pads.length !== (manualAudio ? 0 : save ? 3 : 1) || !pads.every(pad => Array.isArray(pad) && pad.length > 0 &&
        pad.length <= 3072 && pad.every(n => Number.isInteger(n) && n >= 0 && n <= 255))) throw new Error(failure);
  if (manualAudio) {
    if (manualAudio !== true || hosts.length || save) throw new Error(failure);
    return template + jobPrefix + JSON.stringify({ name, expires, manualAudio, pads: [] }) + jobSuffix + '\n';
  }
  const codec = hosts.length > 0;
  const reads = codec ? hosts.map(host => {
    if (normalizeHost(host) !== host || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) throw new Error(failure);
    return 'https://' + host + serialPath;
  }) : catalystReadPaths.map(path => catalystRestconfBase + path);
  const config = { name, expires, pads, codec, reads, save: save ? catalystRestconfBase + catalystSavePath : undefined };
  return template + jobPrefix + JSON.stringify(config) + jobSuffix + '\n';
}

export function validationJob(template, source) {
  const prefix = template + jobPrefix;
  if (!source.startsWith(prefix) || !source.trimEnd().endsWith(jobSuffix)) throw new Error(failure);
  return JSON.parse(source.trimEnd().slice(prefix.length, -jobSuffix.length));
}

async function idle(api, id, signal) {
  const tree = await api.status(id, ['SystemUnit.State.NumberOfActiveCalls'], signal);
  const calls = tree.SystemUnit?.State?.NumberOfActiveCalls;
  if (![0, '0'].includes(calls?.Value ?? calls)) throw new Error('Wait for the active call to end.');
}

export async function prepareValidation(api, ids, signal) {
  const ready = await Promise.all(ids.map(async id => {
    const commands = await api.commandSchema(id, validationCommands, signal);
    if (!validationCommands.every(command => Object.hasOwn(commands, command))) return false;
    await idle(api, id, signal);
    return await api.configuration(id, 'Macros.Mode', signal) === 'On';
  }));
  if (!ready.every(Boolean)) return false;
  for (const [key, expected] of Object.entries(codecHttpSettings)) {
    const enabled = async (id) => String(await api.configuration(id, key, signal)).toLowerCase() === expected.toLowerCase();
    for (const id of ids) {
      if (await enabled(id)) continue;
      signal?.throwIfAborted();
      await api.setConfiguration(id, key, expected, signal);
      if (!await enabled(id)) throw new Error('Could not confirm ' + key.replace('.', ' ') + ' is ' + expected + ' on the codec.');
    }
  }
  return true;
}

function pause(signal) {
  signal.throwIfAborted();
  return new Promise(resolve => {
    const timer = setTimeout(done, 750);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

async function inventory(api, id, signal) {
  const result = await api.command(id, 'Macros.Macro.Get', { Content: 'False' }, signal);
  if (Array.isArray(result)) throw new Error(failure);
  const records = [result.Macro ?? []].flat();
  if ((!result.Macro && Object.keys(result).some(key => key !== 'status')) ||
      records.some(record => typeof record?.Name !== 'string')) throw new Error(failure);
  return records.map(record => record.Name.replace(/\.js$/i, ''));
}

async function cleanup(api, id, name) {
  // Cancellation of the UI operation must not cancel its cleanup.
  const signal = AbortSignal.timeout(30000);
  const names = [name, name + '_Result'];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const remaining = await inventory(api, id, signal);
      for (const Name of names) {
        if (!remaining.includes(Name)) continue;
        if (Name === name) await api.command(id, 'Macros.Macro.Deactivate', { Name }, signal).catch(() => {});
        await api.command(id, 'Macros.Macro.Remove', { Name }, signal).catch(() => {});
      }
      if (!(await inventory(api, id, signal)).some(key => names.includes(key))) return;
    } catch {
      signal.throwIfAborted();
    }
    if (attempt < 2) await pause(signal);
  }
  throw new Error(failure);
}

async function readMacro(api, id, Name, signal) {
  const result = await api.command(id, 'Macros.Macro.Get', { Name, Content: 'True' }, signal);
  const record = [result.Macro].flat().find(item => item?.Name === Name);
  if (typeof record?.Content !== 'string') throw new Error(failure);
  return record.Content.replace(/\r\n/g, '\n').trimEnd();
}

// A lost connection between Save and Activate leaves no running timer. Only
// recover expired records bearing this installer's template and matching job ID.
async function recoverExpired(api, id, signal) {
  const records = await inventory(api, id, signal);
  const jobs = new Set(records.map(key => key.replace(/_Result$/, '')).filter(key => validationName.test(key)));
  for (const name of jobs) {
    let expires;
    if (records.includes(name)) {
      const source = await readMacro(api, id, name, signal);
      const job = validationJob(api.validationTemplate, source);
      if (job.name !== name) throw new Error(failure);
      expires = job.expires;
    }
    if (records.includes(name + '_Result')) {
      const content = await readMacro(api, id, name + '_Result', signal);
      if (!content.startsWith('// ')) throw new Error(failure);
      const result = JSON.parse(content.slice(3));
      if (result.name !== name || (expires !== undefined && expires !== result.expires)) throw new Error(failure);
      expires = result.expires;
    }
    if (!Number.isSafeInteger(expires) || expires > Date.now()) throw new Error(failure);
    await cleanup(api, id, name);
  }
}

async function withValidation(api, id, { targets = [], token, save = false, manualAudio = false }, parent, operation) {
  const signal = AbortSignal.any([AbortSignal.timeout(90000), ...(parent ? [parent] : [])]);
  const name = 'DWS_Validate_' + crypto.randomUUID().replaceAll('-', '');
  // Separate a fresh random pad in the helper from each masked message on the shared event bus.
  const pads = manualAudio ? [] : Array.from({ length: save ? 3 : 1 }, () => [...crypto.getRandomValues(new Uint8Array(token.length))]);
  const source = validationSource(api.validationTemplate, { name, expires: Date.now() + 180000, pads, manualAudio },
    targets.map(target => target.host), save);
  const command = (path, args) => api.command(id, path, args, signal);
  async function receive(step, message) {
    for (let attempt = 0; attempt < 24; attempt++) {
      signal.throwIfAborted();
      const content = await readMacro(api, id, name + '_Result', signal);
      if (!content.startsWith('// ')) throw new Error(failure);
      const record = JSON.parse(content.slice(3));
      if (record.name !== name || !Array.isArray(record.results)) throw new Error(failure);
      if (record.step === step) return record.results;
      // A repeated step can only republish its cached result or be ignored.
      if (attempt === 11 && message && record.step === step - 1) await command('Message.Send', message);
      await pause(signal);
    }
    throw new Error(failure);
  }
  let step = 0;
  async function exchange() {
    signal.throwIfAborted();
    const masked = manualAudio ? '01' : pads[step].map((byte, i) => (byte ^ token.charCodeAt(i)).toString(16).padStart(2, '0')).join('');
    const message = { Text: name + ':' + step + ':' + masked };
    await command('Message.Send', message);
    return receive(++step, message);
  }

  await recoverExpired(api, id, signal);
  // Reserve space for the response limits in DWS_Validation, JSON escaping and its envelope.
  const responseBytes = targets.length ? targets.length * 4096 * 6 : catalystReadPaths.length * 32768 * 2;
  const resultBytes = 1024 + (manualAudio ? 0 : responseBytes);
  const listing = await command('Macros.Macro.Get', { Content: 'False' });
  const macros = Object.keys(listing).length ? macroInventory(listing) : [];
  const reader = {
    readMacro: async Name => macroDetails(await command('Macros.Macro.Get', { Name, Content: 'True' }), Name),
  };
  const capacity = await checkMacroCapacity(reader, macros, [{ name, active: true, content: source }], resultBytes);
  if (capacity.state !== 'verified') throw Error(capacity.message);
  signal.throwIfAborted();
  try {
    // Let the upload settle before cleaning up even if the user cancels mid-request.
    await api.command(id, 'Macros.Macro.Save', { Name: name, Overwrite: 'False', Transpile: 'False' },
      undefined, source, targets.map(target => target.id));
    signal.throwIfAborted();
    if (await readMacro(api, id, name, signal) !== source.trimEnd()) throw new Error(failure);
    await idle(api, id, signal);
    await command('Macros.Macro.Activate', { Name: name });
    for (let attempt = 0; attempt < 20; attempt++) {
      signal.throwIfAborted();
      if ((await inventory(api, id, signal)).includes(name + '_Result')) {
        await receive(0);
        return await operation(exchange);
      }
      if (attempt === 2) {
        await idle(api, id, signal);
        await command('Macros.Runtime.Restart');
      }
      await pause(signal);
    }
    throw new Error(failure);
  } finally {
    await cleanup(api, id, name);
  }
}

export function stageManualAudio(api, id, signal) {
  return withValidation(api, id, { manualAudio: true }, signal, async exchange => {
    const results = await exchange();
    return results.length === 1 && results[0] === true;
  });
}

export function validatePeers(api, id, targets, credentials, signal) {
  return withValidation(api, id, { targets, token: basicToken(credentials) }, signal, async exchange => {
    const serials = await exchange();
    return targets.map(({ serial }, i) => Boolean(serial) && typeof serials[i] === 'string' &&
      normalizeSerial(serials[i]) === serial);
  });
}

export async function validateWebexCatalyst(api, id, credentials, room, signal, expected) {
  if (!await prepareValidation(api, [id], signal)) throw new Error(failure);
  return withValidation(api, id, { token: basicToken(credentials), save: Boolean(expected) }, signal, async exchange => {
    // inspectCatalyst requests all three paths together. Share a single macro
    // read for each inspection and discard the snapshot before the recheck.
    let snapshot;
    const primary = {
      async catalystRequest(method, path) {
        if (method === 'Get' && catalystReadPaths.includes(path)) {
          snapshot ??= exchange();
          return (await snapshot)[catalystReadPaths.indexOf(path)];
        }
        if (expected && method === 'Post' && path === catalystSavePath) {
          await idle(api, id, signal);
          snapshot = undefined;
          return (await exchange())[0];
        }
        throw new Error(failure);
      },
    };
    return expected ? persistCatalyst(primary, credentials, room, expected, signal) : inspectCatalyst(primary, credentials, room);
  });
}
