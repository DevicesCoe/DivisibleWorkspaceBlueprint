import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { normalizeHost, normalizeSerial, openCodecSession, primaryCompatibilityIssues } from '../src/device.js';

function fakeCodec({
  serial = 'ABC123',
  activeCalls = '0',
  rejectConfig,
  macroInventory = { Macro: [{ Name: 'DWS_Core', Active: 'True' }] },
  peripherals = { ConnectedDevice: [
    { Type: 'AudioMicrophone', Name: 'Table Microphone Pro', SerialNumber: 'MIC-1', ID: 'mic-1', Status: 'Connected' },
    { Type: 'RoomScheduler', Name: 'Scheduler', Role: 'Scheduler', Status: 'Connected' },
    { Type: 'TouchPanel', Status: 'LostConnection' },
  ] },
  hang = false,
  becomeReady = true,
} = {}) {
  const xapi = new EventEmitter();
  const operations = [];
  let closed = 0;
  xapi.status = {
    get: async (name) => {
      operations.push(['status', name]);
      if (hang) return new Promise(() => {});
      return {
        'SystemUnit Hardware Module SerialNumber': { Value: serial },
        'SystemUnit ProductPlatform': 'Codec Pro G2',
        'SystemUnit Software Version': 'RoomOS 26.1.0',
        'SystemUnit State NumberOfActiveCalls': activeCalls,
        'Peripherals ConnectedDevice': peripherals,
        'Video Input Connector 1 Connected': 'True',
        'Video Input Connector 2 Connected': { Value: 'True' },
        'Video Input Connector 3 Connected': 'False',
      }[Array.isArray(name) ? name.join(' ') : name];
    },
  };
  xapi.config = {
    get: async (name) => {
      operations.push(['config', name]);
      if (name === rejectConfig) throw new Error('Denied');
      return {
        'Macros Mode': 'On',
        'HttpClient Mode': 'On',
        'HttpClient AllowInsecureHTTPS': true,
        'Video Input CameraConfigMode': 'Auto',
      }[name];
    },
  };
  xapi.command = async (name, params) => {
    operations.push(['command', name, params]);
    return macroInventory;
  };
  xapi.close = () => {
    closed += 1;
    xapi.emit('close');
  };

  return {
    xapi,
    operations,
    get closed() { return closed; },
    connect: (address, options) => {
      assert.equal(address, 'wss://codec.example.com');
      assert.deepEqual(options, { username: 'admin', password: 'test-fixture', loglevel: 'silent' });
      if (becomeReady) queueMicrotask(() => xapi.emit('ready'));
      return xapi;
    },
  };
}

const credentials = { host: 'codec.example.com', username: 'admin', password: 'test-fixture' };

test('normalizes endpoint identity and rejects ambiguous or insecure inputs', () => {
  assert.equal(normalizeHost(' https://CODEC.example.com:8443/ '), 'codec.example.com:8443');
  assert.equal(normalizeHost('[2001:db8::1]'), '[2001:db8::1]');
  assert.equal(normalizeSerial(' abc-123 '), 'ABC123');
  for (const host of ['http://codec.example.com', 'user@codec.example.com', 'codec.example.com/path', 'codec.example.com?x=1', 'codec.example.com\\x']) {
    assert.throws(() => normalizeHost(host));
  }
});

test('reads identity, configuration and macro inventory without a setup write', async () => {
  const target = fakeCodec();
  const session = await openCodecSession(target.connect, credentials);
  assert.equal(await session.readIdentity(), 'ABC123');
  assert.equal(target.operations.length, 1);
  assert.deepEqual(await session.readChecks(), {
    platform: 'Codec Pro G2',
    roomOs: 'RoomOS 26.1.0',
    activeCalls: 0,
    macroMode: 'On',
    httpClientMode: 'On',
    httpClientTrust: true,
    cameraMode: 'Auto',
    macros: [{ name: 'DWS_Core', active: true }],
    peripherals: [
      { type: 'AudioMicrophone', name: 'Table Microphone Pro', role: null, serial: 'MIC-1', id: 'mic-1' },
      { type: 'RoomScheduler', name: 'Scheduler', role: 'Scheduler', serial: null, id: null },
    ],
    videoInputs: [true, true],
  });
  assert.deepEqual(target.operations.filter(([type]) => type === 'command'), [
    ['command', 'Macros Macro Get', { Content: 'False' }],
  ]);
  session.close();
  session.close();
  assert.equal(target.closed, 1);
});

test('reports malformed or unavailable results as unknown', async () => {
  const target = fakeCodec({ activeCalls: 'Disconnected', rejectConfig: 'Macros Mode', macroInventory: {}, peripherals: {} });
  const session = await openCodecSession(target.connect, credentials);
  const observed = await session.readChecks();
  assert.equal(observed.activeCalls, null);
  assert.equal(observed.macroMode, null);
  assert.equal(observed.macros, null);
  assert.equal(observed.peripherals, null);
  session.close();
});

test('checks the third video input only for Three Way and reports known Primary incompatibilities', async () => {
  const target = fakeCodec();
  const session = await openCodecSession(target.connect, credentials);
  const twoWay = await session.readChecks();
  assert.deepEqual(primaryCompatibilityIssues(twoWay), []);
  const threeWay = await session.readChecks(true);
  assert.deepEqual(threeWay.videoInputs, [true, true, false]);
  assert.match(primaryCompatibilityIssues(threeWay)[0], /video input 3/);
  assert.match(primaryCompatibilityIssues({ roomOs: 'ce11.30.1' })[0], /11.31 or newer/);
  assert.match(primaryCompatibilityIssues({ platform: 'Desk Pro' })[0], /supported codec models/);
  assert.deepEqual(primaryCompatibilityIssues({ platform: 'Room Kit EQ', roomOs: 'RoomOS 26.1.0', videoInputs: [null] }), []);
  session.close();
});

test('timeouts, cancellation, and lost connections release the session', async () => {
  const unavailable = fakeCodec({ becomeReady: false });
  await assert.rejects(openCodecSession(unavailable.connect, credentials, { connectTimeout: 3 }), /timed out/);
  assert.equal(unavailable.closed, 1);

  const controller = new AbortController();
  const cancelled = fakeCodec({ becomeReady: false });
  const connection = openCodecSession(cancelled.connect, credentials, { signal: controller.signal });
  controller.abort();
  await assert.rejects(connection, { name: 'AbortError' });
  assert.equal(cancelled.closed, 1);

  const target = fakeCodec({ hang: true });
  const disconnections = [];
  const session = await openCodecSession(target.connect, credentials, {
    onDisconnect: (message) => disconnections.push(message),
    readTimeout: 3,
  });
  assert.equal(await session.readIdentity(), null);
  const outstanding = session.readIdentity();
  target.xapi.emit('error', new Error('Device disconnected'));
  assert.equal(await outstanding, null);
  assert.equal(disconnections.length, 1);
  assert.equal(target.closed, 1);
});
