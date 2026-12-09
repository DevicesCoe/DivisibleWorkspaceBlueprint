import assert from 'node:assert/strict';
import test from 'node:test';
import { roomPlan } from '../src/plan.js';

async function payload(macros, name) {
  const source = macros.find((macro) => macro.name === name).content;
  const module = await import('data:text/javascript,' + encodeURIComponent(source));
  return module.default;
}

test('previews the Two Way runtime and generated payloads for each codec with redacted secrets', async () => {
  const [primary, node] = roomPlan({
    target: { host: 'primary.example.test' },
    room: { topology: 'two-way', switchModel: 'C9200CX-8P' },
    settings: {
      nodes: [{ host: 'node.example.test', alias: 'South', displays: '2', presenter: 'None' }],
      microphoneSource: 'ip:MIC-PRESENTER',
      automation: 'Presenter',
      ducking: false,
    },
    primary: { platform: 'Codec Pro', peripherals: [
      { type: 'AudioMicrophone', serial: 'MIC-PRESENTER' },
      { type: 'AudioMicrophone', serial: 'MIC-AUDIENCE' },
    ] },
    nodeChecks: [{ observed: { platform: 'Codec Pro G2', peripherals: [
      { type: 'AudioMicrophone', serial: 'MIC-NODE' },
      { role: 'Controller', id: 'NAV-NODE' },
    ] } }],
    release: { tag: 'v1.2.3', files: [
      { name: 'DWS_Core.js', scope: 'primary' }, { name: 'DWS_Audio.js', scope: 'primary' },
      { name: 'DWS_Images.js', scope: 'primary' }, { name: 'DWS_Node.js', scope: 'node' },
    ] },
  });
  assert.deepEqual(primary.macros.map(({ name }) => name),
    ['DWS_Core.js', 'DWS_Audio.js', 'DWS_Images.js', 'DWS_Config.js', 'DWS_State.js']);
  assert.deepEqual(node.macros.map(({ name }) => name), ['DWS_Node.js', 'DWS_State.js']);
  assert.equal(primary.macros[0].role, 'Save and activate');
  assert.equal(primary.macros[1].role, 'Save as inactive module');
  assert.ok(primary.changes.some((change) => change.includes('1080p60')));
  const config = await payload(primary.macros, 'DWS_Config.js');
  assert.equal(config.VERSION, '1.2.3');
  assert.equal(config.NWAY, 'Two Way');
  assert.equal(config.SWITCH_TYPE, 'C9K-8P');
  assert.equal(config.PRESENTER_MIC, 'MIC-PRESENTER');
  assert.deepEqual(config.PRIMARY_MICS, ['MIC-AUDIENCE']);
  assert.deepEqual(config.NODE1_MICS, ['MIC-NODE']);
  assert.deepEqual(config.NODE2_MICS, []);
  for (const key of ['SWITCH_USERNAME', 'SWITCH_PASSWORD', 'MACRO_LOGIN', 'UNLOCK_PIN']) {
    assert.equal(config[key], '[redacted]');
  }
  assert.deepEqual(await payload(primary.macros, 'DWS_State.js'), { STATE: 'Split' });
  assert.deepEqual(await payload(node.macros, 'DWS_State.js'), {
    VERSION: '1.2.3', STATE: 'Split', SCREENS: '2', NAV_CONTROL: 'NAV-NODE',
    NAV_SCHEDULER: undefined, PLATFORM: 'Codec Pro G2',
  });
});
