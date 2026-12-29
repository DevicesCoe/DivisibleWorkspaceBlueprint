/*========================================================================//
This file is part of the Divisible Workspace Blueprint deployment

Macro Author:  
Mark Lula
Cisco Systems

Contributing Engineers:
Svein Terje Steffensen
Robert(Bobby) McGonigle Jr
Chase Voisin
William Mills
Community Contributors

Complete details for this macro are available on Github:
https://cs.co/dwsblueprint

//=========================================================================//
//                    **** DO NOT EDIT BELOW HERE ****                     //
//=========================================================================*/
import xapi from 'xapi';

const allowedTypes = ['Ethernet', 'USBInterface', 'Microphone'];

const SAM = {
  Status: { Audio: { Zone: {} }, VoiceActivity: false }
};

function debug(...args) {
  console.debug('DWS: SAM', ...args);
}

function debugError(...args) {
  console.error('DWS: SAM', ...args);
}

const runtime = {
  config: undefined,
  zones: new Map(),
  buckets: new Map(),
  subscriptions: new Set(),
  meters: new Map(),
  callback: undefined,
  requestedCallback: undefined,
  generation: 0,
  monitoring: false,
  voiceActivity: false,
  operation: Promise.resolve()
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fail(message) {
  throw new Error(`SAM: ${message}`);
}

function canonicalType(type) {
  const value = String(type || '').toLowerCase();
  if (value == 'ethernet') return 'Ethernet';
  if (value == 'usbinterface') return 'USBInterface';
  if (value == 'microphone') return 'Microphone';
  fail(`Unsupported microphone type [${type}]. Allowed types: ${allowedTypes.join(', ')}`);
}

function xapiConnectorType(type) {
  return type == 'Ethernet' ? 'Ethernet' : type == 'USBInterface' ? 'USBMicrophone' : 'Microphone';
}

function sameValue(left, right) {
  return left !== undefined && right !== undefined &&
    String(left).trim().toLowerCase() == String(right).trim().toLowerCase();
}

function itemId(item) {
  if (!item) return undefined;
  if (item.id !== undefined) return item.id;
  if (item.Id !== undefined) return item.Id;
  return item.ID;
}

function connectedDeviceIdentifier(item) {
  if (!item) return undefined;
  if (item.ID !== undefined) return item.ID;
  if (item.Id !== undefined) return item.Id;
  return item.id;
}

function itemSerial(item) {
  if (!item) return undefined;
  if (item.SerialNumber !== undefined) return item.SerialNumber;
  if (item.serialNumber !== undefined) return item.serialNumber;
  if (item.Serial !== undefined) return item.Serial;
  return item.serial;
}

function itemStreamName(item) {
  if (!item) return undefined;
  if (item.StreamName !== undefined) return item.StreamName;
  return item.streamName;
}

function checkSetup(message) {
  if (!runtime.config) fail(message);
}

function thresholdsFor(zone) {
  const global = runtime.config.Settings.GlobalThreshold;
  const independent = zone.config.Independent_Threshold || {};
  return {
    High: independent.High !== undefined ? independent.High : global.High,
    Low: independent.Low !== undefined ? independent.Low : global.Low
  };
}

function zoneState(zone) {
  const states = zone.connectors.map(connector => connector.state);
  if (!states.length || states.includes('Unset')) {
    if (states.includes('High')) return 'High';
    if (states.includes('Low')) return 'Low';
    return 'Unset';
  }
  return states.includes('High') ? 'High' : 'Low';
}

function zoneInfo(zone) {
  return {
    Id: zone.id,
    Label: zone.label,
    Type: zone.type,
    Connectors: zone.connectors.map(connector => ({
      ConnectorId: connector.id,
      State: connector.state
    })),
    State: zoneState(zone)
  };
}

function makeZoneStatus(zone) {
  return {
    State: { get: () => zoneState(zone) },
    get: () => zoneInfo(zone),
    setConnectorState: (connectorId, newState) => {
      const connector = zone.connectors.find(item => String(item.id) == String(connectorId));
      if (connector) connector.state = newState;
      return Promise.resolve('Ok');
    }
  };
}

function inputKey(type, connectorId) {
  return `${type}:${connectorId}`;
}

function addBucket(bucket) {
  const key = inputKey(bucket.type, bucket.connectorId);
  if (!runtime.buckets.has(key)) runtime.buckets.set(key, []);
  runtime.buckets.get(key).push(bucket);
}

function collectSamples(samples, value) {
  samples.push(Number(value) || 0);
  if (samples.length < runtime.config.Settings.Sample.Size) return undefined;

  const result = samples.slice();
  samples.length = 0;
  return result;
}

function evaluateBucket(bucket, values, connectorData) {
  if (bucket.generation != runtime.generation || !runtime.config) return;

  const average = Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  const thresholds = thresholdsFor(bucket.zone);
  const subId = connectorData && connectorData.SubId;
  let state = subId ? bucket.subStates[subId] : bucket.state;
  if (average >= Number(thresholds.High)) {
    state = runtime.config.Settings.VoiceActivityDetection === 'Off' || runtime.voiceActivity ? 'High' : 'Low';
  } else if (average <= Number(thresholds.Low)) state = 'Low';
  if (subId) bucket.subStates[subId] = state;
  bucket.state = subId ? ethernetState(bucket) : state;
  bucket.connector.state = bucket.state;
  const callback = runtime.callback;
  const revision = bucket.zone.revision;
  if (!callback || bucket.generation != runtime.generation) return;

  const payload = {
    Zone: {
      Label: bucket.zone.label,
      State: zoneState(bucket.zone),
      Id: bucket.zone.id
    },
    Connector: {
      Type: bucket.type,
      State: bucket.state,
      Id: bucket.connectorId,
      ...connectorData
    },
    Assets: bucket.zone.assets,
    DataSet: {
      VuMeter: {
        Average: average,
        Peak: Math.max(...values),
        Sample: values.slice()
      }
    }
  };

  // A consumer may await tracking before switching sources. The same revision
  // must still own the observation when that asynchronous command finishes.
  const current = () => bucket.generation === runtime.generation && runtime.monitoring &&
    revision === bucket.zone.revision && zoneState(bucket.zone) === payload.Zone.State;
  Promise.resolve().then(() => {
    if (current()) return callback(payload, current);
  }).catch(() => debugError('Zone callback failed'));
}

function runStandardBucket(bucket, event) {
  if (bucket.generation != runtime.generation || !runtime.config) return;
  const values = collectSamples(bucket.samples, event.VuMeter);
  if (values) evaluateBucket(bucket, values);
}

function ethernetState(bucket) {
  const states = bucket.subIds.map(id => bucket.subStates[id]);
  if (states.includes('High')) return 'High';
  if (states.length && states.every(state => state == 'Low')) return 'Low';
  if (states.length && states.every(state => state == 'Unset')) return 'Unset';
  return 'Low';
}

function runEthernetBucket(bucket, event) {
  if (bucket.generation != runtime.generation || !runtime.config) return;
  const valuesBySubId = new Map();
  (event.SubId || []).forEach(item => valuesBySubId.set(String(item.id), item));

  bucket.subIds.forEach(subId => {
    const item = valuesBySubId.get(String(subId));
    if (!item) return;
    if (!bucket.samples.has(subId)) bucket.samples.set(subId, []);

    const values = collectSamples(bucket.samples.get(subId), item.VuMeter);
    if (!values) return;

    evaluateBucket(bucket, values, { SubId: subId });
  });
}

function subscribe(node, handler) {
  const stop = node.on(handler);
  if (typeof stop == 'function') runtime.subscriptions.add(stop);
  return stop;
}

function unsubscribeAll() {
  for (const stop of runtime.subscriptions) {
    try { stop(); } catch (error) {}
  }
  runtime.subscriptions.clear();
}

function uniquePhysicalInputs(config) {
  const inputs = new Map();
  config.Zones.forEach(zone => {
    const type = canonicalType(zone.MicrophoneAssignment.Type);
    zone.MicrophoneAssignment.Connectors.forEach(connector => {
      const key = inputKey(type, connector.Id);
      const interval = Number(zone.Independent_Rate || config.Settings.Sample.Rate_In_Ms);
      if (inputs.has(key) && inputs.get(key).interval !== interval) fail('Conflicting rates for a shared meter');
      inputs.set(key, { Id: connector.Id, Type: type, interval });
    });
  });
  return [...inputs.values()];
}

async function stopMeters(only) {
  for (const [key, params] of runtime.meters) {
    if (only && only !== key) continue;
    try {
      const result = await xapi.Command.Audio.VuMeter.Stop(params);
      if (!result || !result.status || result.status === 'OK') runtime.meters.delete(key);
    } catch (error) {
      debugError('Could not stop meter', key);
    }
  }
  if (only ? runtime.meters.has(only) : runtime.meters.size) fail('Some meters could not be stopped');
}

async function startMeters(config, only) {
  for (const input of uniquePhysicalInputs(config)) {
    const key = inputKey(input.Type, input.Id);
    if (only && only !== key) continue;
    const params = { ConnectorId: input.Id, ConnectorType: xapiConnectorType(input.Type) };
    // A lost response may still leave a running meter. Include the attempted
    // start in rollback until Stop has confirmed cleanup.
    runtime.meters.set(key, params);
    const result = await xapi.Command.Audio.VuMeter.Start({ ...params, IntervalMs: input.interval, Source: 'AfterAEC' });
    if (result && result.status && result.status !== 'OK') fail('Meter start rejected');
  }
}

// Resolve the installed assignments once per profile, after any workspace migration.
async function resolveEthernetIds(config) {
  const ethernet = config.Zones.filter(zone => zone.MicrophoneAssignment.Type === 'Ethernet');
  if (!ethernet.length) return;
  const [available, peripherals] = await Promise.all([
    xapi.Status.Audio.Input.Connectors.Ethernet.get(),
    xapi.Status.Peripherals.ConnectedDevice.get()
  ]);
  if (!Array.isArray(available) || !Array.isArray(peripherals)) fail('Invalid Ethernet inventory');
  for (const zone of ethernet) {
    for (const connector of zone.MicrophoneAssignment.Connectors) {
      const serial = connector.Serial || connector.SerialNumber;
      let matches;
      if (serial) {
        const devices = peripherals.filter(item => item.Type === 'AudioMicrophone' &&
          item.Status === 'Connected' && sameValue(itemSerial(item), serial));
        const stream = devices.length === 1 && connectedDeviceIdentifier(devices[0]);
        matches = devices.length === 1 ? available.filter(item =>
          sameValue(itemStreamName(item), stream) || sameValue(itemStreamName(item), serial)) : [];
      } else if (connector.StreamName) {
        matches = available.filter(item => sameValue(itemStreamName(item), connector.StreamName));
      } else {
        matches = available.filter(item => sameValue(itemId(item), connector.Id));
      }
      const id = matches.length === 1 ? Number(itemId(matches[0])) : undefined;
      if (!Number.isInteger(id) || id < 1) {
        fail('Unable to resolve Ethernet microphone');
      }
      connector.Id = id;
    }
  }
}

function validRate(value) {
  const rate = Number(value);
  return Number.isInteger(rate) && rate >= 10 && rate <= 1000 && rate % 10 === 0;
}

function prepareConfiguration(input) {
  if (!input || !input.Settings || !Array.isArray(input.Zones)) {
    fail('Configuration requires Settings and a Zones array');
  }

  const config = clone(input);
  const settings = config.Settings;
  settings.Sample = settings.Sample || {};
  settings.Sample.Size = Number(settings.Sample.Size === undefined ? 4 : settings.Sample.Size);
  settings.Sample.Rate_In_Ms = Number(settings.Sample.Rate_In_Ms === undefined ? 500 : settings.Sample.Rate_In_Ms);
  settings.GlobalThreshold = settings.GlobalThreshold || {};
  settings.GlobalThreshold.High = Number(settings.GlobalThreshold.High === undefined ? 35 : settings.GlobalThreshold.High);
  settings.GlobalThreshold.Low = Number(settings.GlobalThreshold.Low === undefined ? 20 : settings.GlobalThreshold.Low);

  if (!Number.isInteger(settings.Sample.Size) || settings.Sample.Size < 1) fail('Sample.Size must be a positive integer');
  if (!validRate(settings.Sample.Rate_In_Ms)) fail('Invalid meter interval');
  if (settings.Sample.Mode && settings.Sample.Mode !== 'Snapshot') fail('Unsupported sample mode');
  if (settings.VoiceActivityDetection && !['On', 'Off'].includes(settings.VoiceActivityDetection)) fail('Invalid voice activity setting');
  if (!(settings.GlobalThreshold.High > settings.GlobalThreshold.Low)) fail('Invalid global thresholds');

  config.Zones.forEach((zone, index) => {
    const threshold = { ...settings.GlobalThreshold, ...zone.Independent_Threshold };
    if (!(Number(threshold.High) > Number(threshold.Low))) fail('High threshold must exceed Low');
    if (zone.Independent_Rate !== undefined && !validRate(zone.Independent_Rate)) fail('Invalid zone interval');
    zone.id = index + 1;
    zone.Label = zone.Label || `Zone_${zone.id}`;
    zone.Assets = zone.Assets || {};
    if (!zone.MicrophoneAssignment || !Array.isArray(zone.MicrophoneAssignment.Connectors)) {
      fail(`Zone ${zone.id} requires MicrophoneAssignment.Connectors`);
    }
    zone.MicrophoneAssignment.Type = canonicalType(zone.MicrophoneAssignment.Type);
    zone.MicrophoneAssignment.Connectors.forEach(connector => {
      if (connector.Id === undefined && zone.MicrophoneAssignment.Type != 'Ethernet') {
        fail(`Zone ${zone.id} has a connector without an Id`);
      }
      if (zone.MicrophoneAssignment.Type == 'Ethernet') {
        connector.SubId = [...new Set((connector.SubId || []).map(String))];
        if (!connector.SubId.length) fail(`Zone ${zone.id} requires at least one Ethernet SubId`);
      }
    });
  });
  return config;
}

function clearProfile() {
  runtime.config = undefined;
  runtime.zones.clear();
  runtime.buckets.clear();
  SAM.Status.Audio.Zone = {};
}

function buildRuntime(config) {
  clearProfile();
  runtime.config = config;
  config.Zones.forEach(zoneConfig => {
    const zone = {
      id: zoneConfig.id,
      label: zoneConfig.Label,
      revision: 0,
      type: zoneConfig.MicrophoneAssignment.Type,
      assets: zoneConfig.Assets,
      config: zoneConfig,
      connectors: []
    };
    runtime.zones.set(zone.id, zone);
    SAM.Status.Audio.Zone[zone.id] = makeZoneStatus(zone);

    zoneConfig.MicrophoneAssignment.Connectors.forEach(connectorConfig => {
      const connector = { id: connectorConfig.Id, state: 'Unset' };
      zone.connectors.push(connector);
      const bucket = {
        generation: runtime.generation,
        type: zone.type,
        connectorId: connector.id,
        connector,
        zone,
        state: 'Unset',
        samples: zone.type == 'Ethernet' ? new Map() : [],
        subIds: zone.type == 'Ethernet' ? connectorConfig.SubId : [],
        subStates: {}
      };
      bucket.subIds.forEach(subId => { bucket.subStates[subId] = 'Unset'; });
      addBucket(bucket);
    });
  });
}

function resetEthernetInput(id) {
  for (const bucket of runtime.buckets.get(inputKey('Ethernet', id)) || []) {
    // Drop queued zone callbacks and partial sample windows from before the loss.
    bucket.zone.revision++;
    bucket.samples.clear();
    for (const subId of bucket.subIds) bucket.subStates[subId] = 'Unset';
    bucket.state = 'Unset';
    bucket.connector.state = 'Unset';
  }
}

async function subscribeInputs() {
  if (!runtime.callback || !runtime.config) return;
  const generation = runtime.generation;
  const active = () => generation == runtime.generation && !!runtime.config;
  const types = new Set(runtime.config.Zones.map(zone => zone.MicrophoneAssignment.Type));

  if (types.has('Ethernet')) {
    // A disconnected input stays muted to SAM until Start succeeds. The meter
    // map also tracks uncertain starts for cleanup, so it cannot prove readiness.
    const disconnected = new Map();
    runtime.subscriptions.add(() => {
      for (const loss of disconnected.values()) clearTimeout(loss.timer);
      disconnected.clear();
    });
    function restartMeter(id, loss, attempt) {
      const current = () => active() && disconnected.get(id) === loss;
      if (!current() || loss.running) return;
      loss.running = true;
      const key = inputKey('Ethernet', id);
      return enqueue(async () => {
        if (!current()) return;
        try {
          await stopMeters(key);
          if (!current()) return;
          await startMeters(runtime.config, key);
          if (current()) disconnected.delete(id);
        } catch (error) {
          if (!current()) return;
          if (attempt < 3) {
            loss.timer = setTimeout(() => {
              loss.running = false;
              return restartMeter(id, loss, attempt + 1);
            }, 3000);
          } else {
            loss.running = false;
            debugError('Could not restart microphone monitoring', key);
          }
        }
      });
    }
    subscribe(xapi.Event.Audio.Input.Connectors.Ethernet, event => {
      if (!active() || disconnected.has(Number(event.id))) return;
      (runtime.buckets.get(inputKey('Ethernet', event.id)) || []).forEach(bucket => runEthernetBucket(bucket, event));
    });
    // Only a monitored microphone returning to its fixed connector needs a restart.
    subscribe(xapi.Status.Peripherals.ConnectedDevice, device => {
      if (!active() || !device || device.Type !== 'AudioMicrophone') return;
      const serial = itemSerial(device);
      for (const zone of runtime.config.Zones) {
        if (zone.MicrophoneAssignment.Type !== 'Ethernet') continue;
        const mic = zone.MicrophoneAssignment.Connectors.find(item => sameValue(item.Serial || item.SerialNumber, serial));
        if (!mic) continue;
        if (device.Status === 'LostConnection' || device.Status === 'Disconnected') {
          const previous = disconnected.get(mic.Id);
          if (previous) clearTimeout(previous.timer);
          disconnected.set(mic.Id, {});
          resetEthernetInput(mic.Id);
        }
        if (device.Status === 'Connected' && disconnected.has(mic.Id)) {
          return restartMeter(mic.Id, disconnected.get(mic.Id), 0);
        }
        return;
      }
    });
  }
  if (types.has('Microphone')) {
    subscribe(xapi.Event.Audio.Input.Connectors.Microphone, event => {
      if (!active()) return;
      (runtime.buckets.get(inputKey('Microphone', event.id)) || []).forEach(bucket => runStandardBucket(bucket, event));
    });
  }
  if (types.has('USBInterface')) {
    subscribe(xapi.Event.Audio.Input.Connectors.USBMicrophone, event => {
      if (!active()) return;
      (runtime.buckets.get(inputKey('USBInterface', event.id)) || []).forEach(bucket => runStandardBucket(bucket, event));
    });
  }
  if (runtime.config.Settings.VoiceActivityDetection === 'Off') return;
  const activity = xapi.Status.Audio.Microphones.VoiceActivityDetector.Activity;
  let notified = false;
  function update(value) {
    if (!active()) return;
    notified = true;
    runtime.voiceActivity = String(value).toLowerCase() === 'true';
    SAM.Status.VoiceActivity = runtime.voiceActivity;
  }
  subscribe(activity, update);
  try {
    const initial = await activity.get();
    if (!notified) update(initial);
  } catch (error) {
    debugError('Waiting for voice activity status');
  }
}

async function stopMonitoring() {
  runtime.generation++;
  runtime.monitoring = false;
  runtime.callback = undefined;
  unsubscribeAll();
  runtime.voiceActivity = false;
  SAM.Status.VoiceActivity = false;
  await stopMeters();
}

async function startConfiguration(config, callback) {
  buildRuntime(config);
  if (!callback) return;
  runtime.callback = callback;
  try {
    await subscribeInputs();
    await startMeters(config);
    runtime.monitoring = true;
  } catch (error) {
    await stopMonitoring();
    throw error;
  }
}

function enqueue(operation) {
  runtime.operation = runtime.operation.then(operation, operation);
  return runtime.operation;
}

SAM.Setup = configuration => enqueue(async () => {
  // Invalidate the previous profile even if the new inventory cannot be resolved.
  // Keep the requested callback so a valid Setup can resume the same call.
  clearProfile();
  await stopMonitoring();
  const config = prepareConfiguration(configuration);
  await resolveEthernetIds(config);
  await startConfiguration(config, runtime.requestedCallback);
});

SAM.Start = callback => enqueue(async () => {
  checkSetup('Unable to start Zone Monitor before Setup()');
  const handler = callback === undefined ? runtime.requestedCallback : callback;
  if (typeof handler !== 'function') fail('Start requires a callback function');
  runtime.requestedCallback = handler;
  if (runtime.monitoring && handler === runtime.callback) return;
  await stopMonitoring();
  await startConfiguration(runtime.config, handler);
});

SAM.Stop = () => enqueue(async () => {
  runtime.requestedCallback = undefined;
  await stopMonitoring();
});

SAM.List = function () {
  checkSetup('Unable to list Zones before Setup()');
  return [...runtime.zones.values()].map(zone => zoneInfo(zone));
};

export { SAM };