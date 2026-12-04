const CONNECTION_RECOVERY =
  'Check the address and local network, allow local-network access for this site, trust the codec certificate in its Web UI, and verify the administrator credentials.';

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

export function openCodecSession(connect, { host, username, password }, {
  signal,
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
        readChecks: (threeWay = false) => readCodecChecks(xapi, read, threeWay),
      });
    }

    xapi.once('ready', ready);
    xapi.on('error', fail);
    xapi.on('close', fail);
    signal?.addEventListener('abort', cancel, { once: true });
  });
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

export function primaryCompatibilityIssues(codec) {
  const issues = [];
  const supported = ['Codec Pro', 'Codec Pro G2', 'Room Kit EQ', 'Codec EQ'];
  if (codec.platform && !supported.includes(codec.platform)) {
    issues.push(codec.platform + ' is outside the Blueprint’s supported codec models.');
  }
  const version = /^(?:(?:room\s*os|ce)\s*)?(\d+)\.(\d+)\b/i.exec(codec.roomOs ?? '');
  if (version) {
    const major = Number(version[1]);
    const minor = Number(version[2]);
    if (major < 11 || (major === 11 && minor < 31)) {
      issues.push('The Blueprint requires RoomOS 11.31 or newer.');
    }
  }
  for (const [index, connected] of (codec.videoInputs ?? []).entries()) {
    if (connected === false) issues.push('Connect the required source to Primary video input ' + (index + 1) + '.');
  }
  return issues;
}

async function readCodecChecks(xapi, read, threeWay) {
  const inputs = threeWay ? [1, 2, 3] : [1, 2];
  const checks = {
    platform: read(() => xapi.status.get('SystemUnit ProductPlatform'), scalarText),
    roomOs: read(() => xapi.status.get('SystemUnit Software Version'), scalarText),
    activeCalls: read(() => xapi.status.get('SystemUnit State NumberOfActiveCalls'), count),
    macroMode: read(() => xapi.config.get('Macros Mode'), (value) => option(value, ['On', 'Off'])),
    httpClientMode: read(() => xapi.config.get('HttpClient Mode'), (value) => option(value, ['On', 'Off'])),
    httpClientTrust: read(() => xapi.config.get('HttpClient AllowInsecureHTTPS'), booleanValue),
    cameraMode: read(() => xapi.config.get('Video Input CameraConfigMode'), (value) => option(value, ['Auto', 'Manual'])),
    macros: read(() => xapi.command('Macros Macro Get', { Content: 'False' }), macroInventory),
    peripherals: read(() => xapi.status.get('Peripherals ConnectedDevice'), peripheralInventory),
    videoInputs: Promise.all(inputs.map((input) =>
      read(() => xapi.status.get(['Video', 'Input', 'Connector', input, 'Connected']), booleanValue))),
  };
  return Object.fromEntries(await Promise.all(
    Object.entries(checks).map(async ([name, result]) => [name, await result]),
  ));
}
