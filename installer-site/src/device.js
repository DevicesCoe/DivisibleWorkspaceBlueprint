import { logEntries } from './deployment-evidence.js';
import { baselineEvidence } from './prerequisites.js';

const CONNECTION_RECOVERY =
  'Check the address and local network, allow local-network access for this site, trust the codec certificate in its Web UI, and verify the administrator credentials.';
const switchStatusUrl = 'https://169.254.1.254/restconf/data/Cisco-IOS-XE-native:native?fields=version%3Bhostname';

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
      resolve({
        close,
        readIdentity: () => read(() => xapi.status.get('SystemUnit Hardware Module SerialNumber'), scalarText),
        readActiveCalls: () => read(() => xapi.status.get('SystemUnit State NumberOfActiveCalls'), count),
        readChecks: (threeWay = false) => readCodecChecks(xapi, read, threeWay),
        readNodeChecks: () => collectReads({ ...codecInventory(xapi, read), ...baselineReads(xapi, read) }),
        readMacroInventory: () => read(() => xapi.command('Macros Macro Get', { Content: 'False' }), macroInventory),
        readSetting: (path) => read(() => xapi.config.get(path), scalarText),
        catalystRequest: (method, path, credentials, body) => catalystRequest(xapi, read, method, path, credentials, body),
        readSwitch: (credentials, allowInsecure) => readSwitch(xapi, read, credentials, allowInsecure),
        ...(enableDeployment ? deploymentOperations(xapi, read) : {}),
      });
    }

    xapi.once('ready', ready);
    xapi.on('error', fail);
    xapi.on('close', fail);
    signal?.addEventListener('abort', cancel, { once: true });
  });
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
    readMacro: (name) => read(() => xapi.command('Macros Macro Get', { Name: name, Content: 'True' }), (response) => {
      const record = Array.isArray(response?.Macro) ? response.Macro.find((macro) => macro.Name === name) : response?.Macro;
      if (record?.Name !== name || typeof record.Content !== 'string') return null;
      return { source: record.Content, active: booleanValue(record.Active) };
    }),
    setMacroActive: (name, active) => write(() => xapi.command('Macros Macro ' + (active ? 'Activate' : 'Deactivate'), { Name: name })),
    saveMacro: (name, source) => write(() => xapi.command('Macros Macro Save', { Name: name, Overwrite: 'True', Transpile: 'False' }, source)),
    setSetting: (path, value) => write(() => xapi.config.set(path, value)),
    readMacroLogs: (offset = 0) => read(() => xapi.command('Macros Log Get', { Offset: offset }), logEntries),
    requestSplit: (peripheral) => write(() => xapi.command('UserInterface Extensions Widget Action', {
      WidgetId: 'dws_split', Type: 'released', Value: '', Origin: 'Controller', ...(peripheral && { PeripheralId: peripheral }),
    })),
    restartRuntime: () => write(() => xapi.command('Macros Runtime Restart')),
    runtimeRunning: () => read(() => xapi.command('Macros Runtime Status'), (result) => {
      const value = scalarText(result?.RuntimeStatus ?? result?.Runtime ?? result?.State ?? result?.Status ?? result);
      return ['running', 'started'].includes(value?.toLowerCase());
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

function macroInventory(response) {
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

function peripheralInventory(response) {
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
      role: scalarText(record.Role),
      serial: scalarText(record.SerialNumber),
      id: scalarText(record.ID),
    });
  }
  return peripherals;
}

export const supportedCodecModels = Object.freeze(['Codec EQ', 'Codec Pro', 'Codec Pro G2']);

export function codecModel(platform) {
  if (typeof platform !== 'string') return platform;
  const name = platform.trim().replace(/^(?:Cisco\s+)?(?:Webex\s+)?/i, '').replace(/\s+/g, ' ').toLowerCase();
  if (name === 'room kit eq') return 'Codec EQ';
  return supportedCodecModels.find((model) => model.toLowerCase() === name) ?? platform;
}

function versionAtLeast(value, minimumMajor, minimumMinor, prefix = '') {
  if (typeof value !== 'string') return null;
  const version = new RegExp('^' + prefix + '(\\d+)\\.(\\d+)', 'i').exec(value);
  if (!version) return null;
  const major = Number(version[1]);
  const minor = Number(version[2]);
  return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
}

function platformIssues(codec) {
  const issues = [];
  if (codec.platform && !supportedCodecModels.includes(codecModel(codec.platform))) {
    issues.push(codec.platform + ' is outside the Blueprint’s supported codec models.');
  }
  if (roomOsCompatible(codec.roomOs) === false) {
    issues.push('The Blueprint requires RoomOS 11.31 or newer.');
  }
  return issues;
}

function roomOsCompatible(version) {
  return versionAtLeast(version, 11, 31, '(?:(?:room\\s*os|ce)\\s*)?');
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

function codecInventory(xapi, read) {
  return {
    platform: read(() => xapi.status.get('SystemUnit ProductPlatform'), scalarText),
    roomOs: read(() => xapi.status.get('SystemUnit Software Version'), scalarText),
    activeCalls: read(() => xapi.status.get('SystemUnit State NumberOfActiveCalls'), count),
    macroMode: read(() => xapi.config.get('Macros Mode'), (value) => option(value, ['On', 'Off'])),
    macros: read(() => xapi.command('Macros Macro Get', { Content: 'False' }), macroInventory),
    peripherals: read(() => xapi.status.get('Peripherals ConnectedDevice'), peripheralInventory),
  };
}

async function readCodecChecks(xapi, read, threeWay) {
  const inputs = threeWay ? [1, 2, 3] : [1, 2];
  const inventory = codecInventory(xapi, read);
  return collectReads({
    ...inventory,
    ...baselineReads(xapi, read),
    videoInputs: Promise.all(inputs.map((input) =>
      read(() => xapi.status.get(['Video', 'Input', 'Connector', input, 'Connected']), booleanValue))),
    avIntegrator: inventory.platform.then((platform) => codecModel(platform) === 'Codec EQ'
      ? read(() => xapi.status.get('SystemUnit Software OptionKeys AVIntegrator'), booleanValue)
      : null),
  });
}

function baselineReads(xapi, read) {
  return {
    httpClientMode: read(() => xapi.config.get('HttpClient Mode'), (value) => option(value, ['On', 'Off'])),
    httpClientTrust: read(() => xapi.config.get('HttpClient AllowInsecureHTTPS'), booleanValue),
    cameraMode: read(() => xapi.config.get('Video Input CameraConfigMode'), (value) => option(value, ['Auto', 'Manual'])),
  };
}

async function collectReads(checks) {
  return Object.fromEntries(await Promise.all(
    Object.entries(checks).map(async ([name, result]) => [name, await result]),
  ));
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
    const baseline = baselineEvidence(observed, 'Node Codec');
    if (observed.platform && codecModel(observed.platform) !== node.model) {
      issues.push('The Node reports ' + observed.platform + '. Check the selected model.');
    }
    if (baseline.state === 'failed') issues.push(baseline.text);
    if (observed.activeCalls > 0) issues.push('Wait for the Node’s active calls to end.');
    if (issues.length) return { state: 'failed', message: issues.join(' '), observed };
    const unavailable = [
      !observed.platform && 'platform',
      roomOsCompatible(observed.roomOs) !== true && 'RoomOS version',
      observed.activeCalls === null && 'active-call state',
      baseline.state === 'unavailable' && 'baseline settings',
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

async function catalystRequest(xapi, read, method, path, credentials, body) {
  const authorization = basicToken(credentials);
  const params = {
    Url: 'https://169.254.1.254/restconf/' + path,
    Header: ['Accept: application/yang-data+json', 'Authorization: Basic ' + authorization],
    AllowInsecureHTTPS: 'False',
    ResultBody: 'PlainText',
    ResponseSizeLimit: 32_768,
    Timeout: 5,
  };
  if (body !== undefined) params.Header.push('Content-Type: application/yang-data+json');
  return read(() => body === undefined
    ? xapi.command('HttpClient ' + method, params)
    : xapi.command('HttpClient ' + method, params, body), (result) => ({
    status: Number(scalar(result?.StatusCode)), body: scalar(result?.Body),
  }));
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
  const supported = versionAtLeast(version, 17, 15);
  if (supported === null) return null;
  return supported
    ? { state: 'verified', version, hostname, message: 'Switch reachable from the Primary Codec.' }
    : { state: 'failed', version, hostname, message: 'The Catalyst switch requires IOS XE 17.15 or newer.' };
}
