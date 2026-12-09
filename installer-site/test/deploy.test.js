import assert from 'node:assert/strict';
import test from 'node:test';
import { deployRoom } from '../src/deploy.js';
import { runtimeFiles } from '../src/releases.js';
import { simulatedCodecs } from './fixtures/simulated-codec.js';

const codec = {
  platform: 'Codec Pro G2', roomOs: 'RoomOS 26.1.0', activeCalls: 0, macroMode: 'On',
  httpClientMode: 'On', httpClientTrust: true, cameraMode: 'Auto', macros: [], peripherals: [],
};
const primary = { host: 'primary.example.test', serial: 'PRIMARY001' };
const release = { tag: '0.10.3', files: Object.entries(runtimeFiles).map(([name, scope]) => ({ name, scope, source: '// ' + name })) };
const credentials = {
  nodes: { username: 'node-admin', password: 'node-fixture' },
  switch: { username: 'switch-admin', password: 'switch-fixture' }, pin: '0123',
};

function setup(threeWay, scenario) {
  const nodes = [1, ...(threeWay ? [2] : [])].map((number) => ({
    host: 'node-' + number + '.example.test', serial: 'NODE00' + number, alias: 'Room ' + number,
    model: codec.platform, displays: String(number), presenter: 'None',
  }));
  const reviewed = {
    target: primary,
    room: { topology: threeWay ? 'three-way' : 'two-way', switchModel: threeWay ? 'C9200CX-12P' : 'C9200CX-8P' },
    settings: { nodes, microphoneSource: 'usb', automation: 'Off', ducking: false },
    primary: { ...codec, videoInputs: threeWay ? [true, true, true] : [true, true] },
    nodeChecks: nodes.map(() => ({ observed: codec })),
    release,
  };
  const operations = [];
  const progress = [];
  const args = {
    reviewed, credentials, release, switchCertified: true, wait: async () => {},
    open: simulatedCodecs(reviewed, { scenario, operations }), onProgress: (event) => progress.push(event),
  };
  return { args, operations, progress };
}

for (const threeWay of [false, true]) {
  test('stages all files and independently verifies each codec in ' + (threeWay ? 'Three Way' : 'Two Way'), async () => {
    const { args, operations, progress } = setup(threeWay);
    assert.deepEqual(await deployRoom(args), { state: 'verified' });
    const nodesFirst = threeWay ? [1, 2, 0] : [1, 0];
    assert.deepEqual(operations.filter(([kind]) => kind === 'activate').map(([, index]) => index), nodesFirst);
    const activation = operations.findIndex(([kind]) => kind === 'activate');
    const saves = operations.map(([kind], index) => kind === 'save' ? index : -1).filter((index) => index >= 0);
    assert.ok(saves.at(-1) < activation);
    for (const index of saves) {
      const [, device, name] = operations[index];
      assert.deepEqual(operations[index + 1], ['read', device, name]);
    }
    for (const index of nodesFirst) {
      const restart = operations.findIndex(([kind, target]) => kind === 'restart' && target === index);
      assert.deepEqual(operations.slice(restart + 1, restart + 3), [['close', index], ['open', index]]);
    }
    assert.equal(progress.filter(({ state }) => state === 'verified').length, nodesFirst.length);
    assert.ok(!JSON.stringify(progress).includes(credentials.nodes.password));
  });
}

test('known switch failure, stale equipment, and wrong, busy or unreachable Node 2 stop all writes', async () => {
  const noWrites = ['save', 'set', 'activate', 'deactivate', 'restart'];
  for (const scenario of ['switch-outdated', 'node-2-mismatch', 'node-2-busy', 'node-2-unavailable']) {
    const { args, operations, progress } = setup(true, scenario);
    assert.deepEqual(await deployRoom(args), { state: 'failed', writeAttempted: false });
    assert.ok(!operations.some(([kind]) => noWrites.includes(kind)));
    assert.match(progress.at(-1).label, scenario.startsWith('node-2') ? /Node 2/ : /Primary Codec/);
  }
  const { args, operations, progress } = setup(true);
  const open = args.open;
  args.open = async (target, index) => {
    const session = await open(target, index);
    if (index !== 2) return session;
    const observed = await session.readNodeChecks();
    return { ...session, readNodeChecks: async () => ({ ...observed,
      peripherals: [{ type: 'AudioMicrophone', serial: 'NEW-MIC' }],
    }) };
  };
  assert.deepEqual(await deployRoom(args), { state: 'failed', writeAttempted: false });
  assert.match(progress.at(-1).detail, /configuration changed/);
  assert.ok(!operations.some(([kind]) => noWrites.includes(kind)));
});

test('switch observation may fall back only to an installer certification', async () => {
  const allowed = setup(false, 'switch-unavailable');
  assert.deepEqual(await deployRoom(allowed.args), { state: 'verified' });
  const blocked = setup(false, 'switch-unavailable');
  blocked.args.switchCertified = false;
  assert.deepEqual(await deployRoom(blocked.args), { state: 'failed', writeAttempted: false });
});

test('partial writes and readback failures retain progress and prevent activation', async () => {
  for (const scenario of ['node-2-write-failed', 'node-2-readback-failed']) {
    const { args, operations, progress } = setup(true, scenario);
    assert.deepEqual(await deployRoom(args), { state: 'failed', writeAttempted: true });
    assert.ok(!operations.some(([kind]) => kind === 'activate'));
    assert.equal(progress.at(-1).state, 'failed');
    assert.match(progress.at(-1).label, /Node 2/);
    assert.ok(progress.some(({ label, stage, state }) => label.includes('Node 1') && stage === 'Stage settings and files' && state === 'complete'));
  }
});

test('startup verification requires the Primary room controls to report Split', async () => {
  const { args, progress } = setup(true, 'primary-not-split');
  assert.deepEqual(await deployRoom(args), { state: 'failed', writeAttempted: true });
  assert.match(progress.at(-1).label, /Primary Codec/);
  assert.equal(progress.at(-1).stage, 'Verify Split');
});
