import { catalystRestconfBase, iosXeCompatible } from './catalyst.js';
import { validationSignals } from './validation/signals.js';
import { logEntries } from './deployment-evidence.js';

const CONNECTION_RECOVERY =
  'Check the address and local network, allow local-network access for this site, trust the codec certificate in its Web UI, and verify the administrator credentials.';
const switchStatusUrl = 'https://169.254.1.254/restconf/data/Cisco-IOS-XE-native:native?fields=version%3Bhostname';
export const minimumRoomOs = '27.1.1';
const roomOsMinimumParts = minimumRoomOs.split('.').map(Number);
const roomOsVersion = /^(?:(?:room\s*os|ce)\s*)?(\d+)\.(\d+)\.(\d+)(?:\.\d+)?(?:[. ](?:[a-f\d]{7,40}|build))?$/i;

export function normalizeHost(input) {
  const address = input.trim();
  if (!address || /[\s\\]/.test(address)) throw new Error('Enter the Primary Codec hostname or IP address.');

  const candidate = address.includes('://') ? address : 'https://' + address;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('Enter a valid hostname or IP address for the Primary Codec.');
  }

  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || url.hostname === '0.0.0.0') {
    throw new Error('Use the codec hostname, IP address, or HTTPS address without credentials or a path.');
  }
  return url.host;
}

export function normalizeSerial(value) {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function basicToken({ username, password }) {
  const bytes = new TextEncoder().encode(username + ':' + password);
  return btoa(String.fromCharCode(...bytes));
}

export function openCodecSession(connect, { host, username, password }, {
  signal,
  enableDeployment = false,
  onDisconnect = () => {},
  connectTimeout = 20_000,
  readTimeout = 8_000,
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Connection cancelled.', 'AbortError'));
      return;
    }

    let xapi;
    try {
      xapi = connect('wss://' + normalizeHost(host), { username, password, loglevel: 'silent' });
    } catch {
      reject(new Error('Unable to open a codec connection. ' + CONNECTION_RECOVERY));
      return;
    }

    let state = 'connecting';
    const pending = new Set();
    const timer = setTimeout(() => fail('The codec connection timed out.'), connectTimeout);

    function close() {
      if (state === 'closed') return;
      state = 'closed';
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      xapi.removeListener('ready', ready);
      xapi.removeListener('close', fail);
      // JSXAPI can emit further errors while closing its WebSocket.
      xapi.removeListener('error', fail);
      xapi.on('error', () => {});
      for (const finish of pending) finish();
      xapi.close();
    }

    function cancel() {
      close();
      reject(new DOMException('Connection cancelled.', 'AbortError'));
    }

    function fail(reason) {
      const wasConnecting = state === 'connecting';
      close();
      if (wasConnecting) {
        const message = reason === 'The codec connection timed out.'
          ? reason
          : 'Could not sign in to the Primary Codec.';
        reject(new Error(message + ' ' + CONNECTION_RECOVERY));
      } else {
        onDisconnect('Connection to the Primary Codec was lost. Reconnect to refresh its checks.');
      }
    }

    function read(operation, decode) {
      if (state !== 'ready') return Promise.resolve(null);
      return new Promise((resolve) => {
        function finish(value = null) {
          if (!pending.delete(finish)) return;
          clearTimeout(deadline);
          resolve(value);
        }
        const deadline = setTimeout(finish, readTimeout);
        pending.add(finish);
        Promise.resolve().then(operation).then(decode).then(finish, () => finish());
      });
    }

    function ready() {
      state = 'ready';
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve({ close, ...codecOperations(xapi, read, { enableDeployment }) });
    }

    xapi.once('ready', ready);
    xapi.on('error', fail);
    xapi.on('close', fail);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function codecOperations(xapi, read, { enableDeployment, connected, cameraStatus, peripherals = () => readPeripherals(xapi, read) }) {
  return {
    validation: validationSignals(xapi, read, connected, cameraStatus),
    readIdentity: () => read(() => xapi.status.get('SystemUnit Hardware Module SerialNumber'), scalarText),
    readExperience: () => readCodecExperience(xapi, read),
    checkInstallerSoftware: async () => {
      const version = await readRoomOsVersion(xapi, read);
      return { version, supported: roomOsCompatible(version) };
    },
    readActiveCalls: () => read(() => xapi.status.get('SystemUnit State NumberOfActiveCalls'), count),
    readChecks: (threeWay = false) => readCodecChecks(xapi, read, threeWay, peripherals),
    readNodeChecks: () => collectReads(codecInventory(xapi, read, peripherals)),
    readMacroInventory: () => read(() => xapi.command('Macros Macro Get', { Content: 'False' }), macroInventory),
    readPeripherals: peripherals,
    readSetting: (path) => read(() => xapi.config.get(path), (value) => {
      const result = scalar(value);
      return typeof result === 'boolean' ? String(result) : scalarText(result);
    }),
    catalystRequest: (method, path, credentials, body) => catalystRequest(xapi, read, method, path, credentials, body),
    readSwitch: (credentials, allowInsecure) => readSwitch(xapi, read, credentials, allowInsecure),
    ...(enableDeployment ? deploymentOperations(xapi, read) : {}),
  };
}

function deploymentOperations(xapi, read) {
  async function write(operation) {
    const completed = await read(operation, (response) => {
      const status = scalarText(response?.status ?? response?.Status);
      return !status || status.toLowerCase() === 'ok';
    });
    if (completed !== true) throw new Error('The codec did not acknowledge the write.');
  }

  return {
    readMacro: (name) => read(() => xapi.command('Macros Macro Get', { Name: name, Content: 'True' }), response => macroDetails(response, name)),
    setMacroActive: (name, active) => write(() => xapi.command('Macros Macro ' + (active ? 'Activate' : 'Deactivate'), { Name: name })),
    saveMacro: (name, source, overwrite = false) => write(() => xapi.command('Macros Macro Save', {
      Name: name, Overwrite: overwrite ? 'True' : 'False', Transpile: 'False',
    }, source)),
    setSetting: (path, value) => write(() => xapi.config.set(path, value)),
    readMacroLogs: (offset = 0) => read(() => xapi.command('Macros Log Get', { Offset: offset }), logEntries),
    requestSplit: (peripheral) => write(() => xapi.command('UserInterface Extensions Widget Action', {
      WidgetId: 'dws_split', Type: 'released', Value: '', Origin: 'Controller', ...(peripheral && { PeripheralId: peripheral }),
    })),
    restartRuntime: () => write(() => xapi.command('Macros Runtime Restart')),
    runtimeRunning: () => read(() => xapi.command('Macros Runtime Status'), (result) => {
      const status = macroRuntimeStatus(result);
      return status ? ['Running', 'Started'].includes(status.state) : null;
    }),
    readSplitWidget: () => read(() => xapi.status.get('UserInterface Extensions Widget'), (response) => {
      const widgets = response?.Widget ?? response;
      const records = Array.isArray(widgets) ? widgets : [widgets];
      return scalarText(records.find((record) => scalarText(record?.WidgetId) === 'dws_state')?.Value);
    }),
  };
}

function scalar(value) {
  if (Array.isArray(value)) return value.length === 1 ? scalar(value[0]) : null;
  if (value && typeof value === 'object') return scalar(value.Value);
  return value ?? null;
}

function scalarText(value) {
  const result = scalar(value);
  return typeof result === 'string' && result.trim() ? result.trim() : null;
}

function booleanValue(value) {
  const result = scalar(value);
  if (result === true || result === 'True') return true;
  if (result === false || result === 'False') return false;
  return null;
}

/**
 * Decode one explicit runtime signal. Command acknowledgements and conflicting
 * readings leave liveness unknown.
 * @param {unknown} result Macros Runtime Status response.
 * @returns {{field: string, state: string}|undefined}
 */
export function macroRuntimeStatus(result) {
  const fields = ['RuntimeStatus', 'Runtime', 'State', 'Status', 'RuntimeState', 'MacrosRuntimeStatus', 'Running', 'IsRunning']
    .filter(key => result?.[key] != null);
  if (fields.length > 1) return;
  const field = fields[0] ?? 'Value';
  if (field === 'Running' || field === 'IsRunning') {
    const running = booleanValue(result[field]);
    if (running !== null) return { field, state: running ? 'Running' : 'Not running' };
    return;
  }
  const value = scalarText(fields.length ? result[field] : result)?.toLowerCase();
  const state = ['Running', 'Started', 'Stopped', 'Starting', 'Stopping'].find(item => item.toLowerCase() === value);
  if (state) return { field, state };
}

function count(value) {
  const result = scalar(value);
  if (typeof result === 'string' && !/^\d+$/.test(result)) return null;
  if (typeof result !== 'string' && typeof result !== 'number') return null;
  const parsed = Number(result);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function option(value, allowed) {
  const text = scalarText(value);
  return allowed.find((candidate) => candidate.toLowerCase() === text?.toLowerCase()) ?? null;
}

/**
 * @param {object} response Macro.Get result including content.
 * @param {string} name Requested saved name.
 * @returns {object|null} Unique matching source and activation flag.
 */
export function macroDetails(response, name) {
  const records = [response?.Macro].flat();
  if (records.length !== 1 || records[0]?.Name !== name || typeof records[0].Content !== 'string') return null;
  return { source: records[0].Content, active: booleanValue(records[0].Active) };
}

/** @param {object} response Macro.Get listing. @returns {object[]|null} Saved names and flags. */
export function macroInventory(response) {
  if (response === null || typeof response !== 'object') return null;
  const records = Array.isArray(response)
    ? response
    : (Array.isArray(response.Macro) ? response.Macro : [response.Macro]);
  if (!Array.isArray(response) && !Object.hasOwn(response, 'Macro')) {
    return Object.keys(response).every((key) => key === 'status') && response.status === 'OK' ? [] : null;
  }
  const macros = [];
  for (const record of records) {
    const name = scalarText(record?.Name);
    if (!name) return null;
    macros.push({ name, active: booleanValue(record.Active) });
  }
  return macros.sort((left, right) => left.name.localeCompare(right.name));
}

export function peripheralInventory(response) {
  const inventory = Array.isArray(response) ? response : (response?.ConnectedDevice ?? response);
  if (!Array.isArray(inventory) && !inventory?.Type) return null;
  const records = Array.isArray(inventory) ? inventory : [inventory];
  const peripherals = [];
  for (const record of records) {
    const type = scalarText(record?.Type);
    if (!type) return null;
    const status = scalarText(record.Status);
    if (status && status !== 'Connected') continue;
    peripherals.push({
      type,
      name: scalarText(record.Name),
      model: option(record.Model, ['TableStand', 'WallMount']),
      role: scalarText(record.Role),
      serial: scalarText(record.SerialNumber),
      id: scalarText(record.ID),
    });
  }
  return peripherals;
}

export function missingPeripherals(peripherals) {
  if (!Array.isArray(peripherals)) return null;
  const microphone = peripherals.some(({ type, name }) => type === 'AudioMicrophone' &&
    /^(?:Cisco\s+)?(?:Ceiling|Table)\s+Microphone\s+Pro$/i.test(name));
  const navigator = peripherals.some(({ type, role, name, model }) => type === 'TouchPanel' && role === 'Controller' &&
    (model === 'TableStand' || model === 'WallMount' || /\bNavigator\b/i.test(name)));
  const missing = [];
  if (!navigator) missing.push('a Room Navigator in Control Mode');
  if (!microphone) missing.push('either a Cisco Ceiling Microphone Pro or a Cisco Table Microphone Pro');
  return missing;
}

export function hasRequiredPeripherals(peripherals) {
  return missingPeripherals(peripherals)?.length === 0;
}

export function connectedCameraInventory(response) {
  const records = Array.isArray(response) ? response : [response];
  const cameras = [];
  for (const record of records) {
    const connected = booleanValue(record?.Connected);
    if (connected === null) return null;
    if (!connected) continue;
    cameras.push({ type: 'Camera', name: scalarText(record.Model), model: null, role: null,
      serial: scalarText(record.SerialNumber), id: null });
  }
  return cameras;
}

function readPeripherals(xapi, read) {
  return read(() => xapi.status.get('Peripherals ConnectedDevice'), peripheralInventory);
}

export const supportedCodecModels = Object.freeze(['Codec EQ', 'Codec Pro', 'Codec Pro G2']);
const teamsCodecModels = Object.freeze(['Codec Pro G2']);

export function codecModelsForExperience(experience) {
  return experience === 'mtr' ? teamsCodecModels : supportedCodecModels;
}

export function codecModel(platform) {
  if (typeof platform !== 'string') return platform;
  const name = platform.trim().replace(/^(?:Cisco\s+)?(?:Webex\s+)?/i, '').replace(/\s+/g, ' ').toLowerCase();
  if (name === 'room kit eq') return 'Codec EQ';
  if (name === 'room kit pro') return 'Codec Pro';
  if (name === 'room kit pro g2') return 'Codec Pro G2';
  return supportedCodecModels.find((model) => model.toLowerCase() === name) ?? platform;
}

export function roomOsCompatible(value) {
  const match = typeof value === 'string' && roomOsVersion.exec(value.trim());
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (!parts.every(Number.isSafeInteger)) return null;
  for (const [index, minimum] of roomOsMinimumParts.entries()) {
    if (parts[index] !== minimum) return parts[index] > minimum;
  }
  return true;
}

function platformIssues(codec) {
  const issues = [];
  if (codec.platform && !supportedCodecModels.includes(codecModel(codec.platform))) {
    issues.push(codec.platform + ' is outside the Blueprint’s supported codec models.');
  }
  if (roomOsCompatible(codec.roomOs) === false) {
    issues.push('The Blueprint requires RoomOS ' + minimumRoomOs + ' or newer.');
  }
  return issues;
}

export function primaryCompatibilityIssues(codec) {
  const issues = platformIssues(codec);
  if (codecModel(codec.platform) === 'Codec EQ' && codec.avIntegrator === false) {
    issues.push('Install the AV Integrator license on the Primary Codec EQ.');
  }
  for (const [index, connected] of (codec.videoInputs ?? []).entries()) {
    if (connected === false) issues.push('Connect the required source to Primary video input ' + (index + 1) + '.');
  }
  return issues;
}

function readRoomOsVersion(xapi, read) {
  return read(() => xapi.status.get('SystemUnit Software Version'), scalarText);
}

function primaryPlatformExperience(value) {
  const key = scalarText(value)?.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['cisco', 'ciscorooms', 'ciscoroomsexperience', 'roomos', 'webex', 'webexrooms'].includes(key)) return 'cisco';
  if (['microsoft', 'microsoftteams', 'microsoftteamsrooms', 'microsoftteamroom', 'microsoftteamsroomsexperience', 'mtr'].includes(key)) return 'mtr';
  return null;
}

function readCodecExperience(xapi, read) {
  return read(() => xapi.status.get('SystemUnit PrimaryPlatformExperience'), primaryPlatformExperience);
}

function codecInventory(xapi, read, peripherals) {
  return {
    platform: read(() => xapi.status.get('SystemUnit ProductPlatform'), scalarText),
    experience: readCodecExperience(xapi, read),
    roomOs: readRoomOsVersion(xapi, read),
    activeCalls: read(() => xapi.status.get('SystemUnit State NumberOfActiveCalls'), count),
    macros: read(() => xapi.command('Macros Macro Get', { Content: 'False' }), macroInventory),
    peripherals: peripherals(),
  };
}

async function readCodecChecks(xapi, read, threeWay, peripherals) {
  const inputs = threeWay ? [1, 2, 3] : [1, 2];
  const inventory = codecInventory(xapi, read, peripherals);
  return collectReads({
    ...inventory,
    videoInputs: Promise.all(inputs.map((input) =>
      read(() => xapi.status.get(['Video', 'Input', 'Connector', input, 'Connected']), booleanValue))),
    avIntegrator: inventory.platform.then((platform) => codecModel(platform) === 'Codec EQ'
      ? read(() => xapi.status.get('SystemUnit Software OptionKeys AVIntegrator'), booleanValue)
      : null),
  });
}

async function collectReads(checks) {
  return Object.fromEntries(await Promise.all(
    Object.entries(checks).map(async ([name, result]) => [name, await result]),
  ));
}

export async function verifyCodecAdministrator(connect, codec, credentials, signal) {
  let session;
  const close = () => session?.close();
  try {
    session = await openCodecSession(connect, { ...credentials, host: codec.host }, { signal });
    signal?.throwIfAborted();
    signal?.addEventListener('abort', close, { once: true });
    const serial = await session.readIdentity();
    signal?.throwIfAborted();
    if (!serial || normalizeSerial(serial) !== normalizeSerial(codec.serial)) {
      return { verified: false, message: 'The Codec did not match its expected serial number.' };
    }
    const macros = await session.readMacroInventory();
    signal?.throwIfAborted();
    if (!macros) {
      return { verified: false, message: 'Could not verify administrator access on this Codec.' };
    }
    return { verified: true };
  } catch {
    signal?.throwIfAborted();
    return { verified: false, message: 'Could not sign in with these credentials. ' + CONNECTION_RECOVERY };
  } finally {
    signal?.removeEventListener('abort', close);
    close();
  }
}

export async function verifyNodeCodec(connect, node, credentials, signal) {
  let session;
  const close = () => session?.close();
  try {
    session = await openCodecSession(connect, { ...credentials, host: node.host }, { signal });
    if (signal?.aborted) return { state: 'unavailable', message: 'Node verification was cancelled.' };
    signal?.addEventListener('abort', close, { once: true });
    const serial = await session.readIdentity();
    if (!serial) return { state: 'failed', message: 'The Node serial number could not be verified.' };
    if (normalizeSerial(serial) !== normalizeSerial(node.serial)) {
      return { state: 'failed', message: 'The Node did not match its expected serial number.' };
    }

    const observed = await session.readNodeChecks();
    const issues = platformIssues(observed);
    if (observed.platform && codecModel(observed.platform) !== node.model) {
      issues.push('The Node reports ' + observed.platform + '. Check the selected model.');
    }
    if (observed.activeCalls > 0) issues.push('Wait for the Node’s active calls to end.');
    if (issues.length) return { state: 'failed', message: issues.join(' '), observed };
    const unavailable = [
      !observed.platform && 'platform',
      roomOsCompatible(observed.roomOs) !== true && 'RoomOS version',
      observed.activeCalls === null && 'active-call state',
      observed.peripherals === null && 'peripheral inventory',
      observed.macros === null && 'macro inventory',
    ].filter(Boolean);
    if (unavailable.length) {
      return {
        state: 'unavailable',
        message: 'Serial matched. Could not verify ' + unavailable.join(', ') + '. Check the Node account and retry.',
        observed,
      };
    }
    return { state: 'verified', message: 'Serial ' + serial + ' matched.', observed };
  } catch {
    return { state: 'failed', message: 'Unable to reach or sign in to this Node. ' + CONNECTION_RECOVERY };
  } finally {
    signal?.removeEventListener('abort', close);
    close();
  }
}

export function catalystRequestParameters(method, path, credentials, hasBody = false) {
  const authorization = basicToken(credentials);
  const params = {
    Url: catalystRestconfBase + path,
    Header: ['Accept: application/yang-data+json', 'Authorization: Basic ' + authorization],
    AllowInsecureHTTPS: 'True',
    ResultBody: method === 'Post' ? 'None' : 'PlainText',
    ResponseSizeLimit: 32_768,
    Timeout: 5,
  };
  if (hasBody) params.Header.push('Content-Type: application/yang-data+json');
  return params;
}

export function catalystResponse(result) {
  const response = result?.HttpClientGetResult ?? result?.HttpClientPostResult ?? result;
  const statuses = [scalarText(result?.status ?? result?.Status), scalarText(response?.status ?? response?.Status)];
  if (statuses.some((status) => status && status.toLowerCase() !== 'ok')) return null;
  const status = scalar(response?.StatusCode);
  return { status: status === null ? null : Number(status), body: scalar(response?.Body) };
}

async function catalystRequest(xapi, read, method, path, credentials, body) {
  const params = catalystRequestParameters(method, path, credentials, body !== undefined);
  return read(() => body === undefined
    ? xapi.command('HttpClient ' + method, params)
    : xapi.command('HttpClient ' + method, params, body), catalystResponse);
}

async function readSwitch(xapi, read, { username, password }, allowInsecure) {
  const authorization = basicToken({ username, password });
  const result = await read(() => xapi.command('HttpClient Get', {
    Url: switchStatusUrl,
    Header: ['Accept: application/yang-data+json', 'Authorization: Basic ' + authorization],
    AllowInsecureHTTPS: allowInsecure === true ? 'True' : 'False',
    ResultBody: 'PlainText',
    ResponseSizeLimit: 4096,
    Timeout: 5,
  }).catch((error) => {
    const status = error?.data?.StatusCode ?? error?.data?.HttpClientGetResult?.StatusCode;
    return { StatusCode: status };
  }), decodeSwitch);
  return result ?? { state: 'unavailable', message: 'Switch status could not be read through the Primary Codec.' };
}

function decodeSwitch(response) {
  if (!response || typeof response !== 'object') return null;
  const status = Number(scalar(response.StatusCode));
  if (status === 401 || status === 403) {
    return { state: 'failed', message: 'The switch rejected the supplied credentials or access to RESTCONF.' };
  }
  if (status !== 200) return null;
  const native = JSON.parse(response.Body)['Cisco-IOS-XE-native:native'];
  const version = scalarText(native?.version);
  const hostname = scalarText(native?.hostname);
  const supported = iosXeCompatible(version);
  if (supported === null) return null;
  return supported
    ? { state: 'verified', version, hostname, message: 'Switch reachable from the Primary Codec.' }
    : { state: 'failed', version, hostname, message: 'The Catalyst switch requires IOS XE 17.15 or newer.' };
}
