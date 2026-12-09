import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baselineEvidence, installationGuide, prerequisiteDependency, prerequisiteProgress, prerequisites,
  removeBlockedConfirmations, supportedSwitches,
} from '../src/prerequisites.js';

test('Cloud and Premise checklists preserve the registration, account and configuration order', () => {
  const cloud = prerequisites({ registration: 'cloud', topology: 'three-way', schedulerPanels: true });
  assert.deepEqual(cloud.map(({ id }) => id), [
    'wiring', 'switch-usb', 'switch-provisioning', 'cloud-template', 'registration',
    'schedulers', 'baseline', 'node-accounts', 'switch-save',
  ]);
  assert.match(cloud.find(({ id }) => id === 'registration').detail, /both Node Codecs/);
  const premise = prerequisites({ registration: 'premise', topology: 'two-way', schedulerPanels: false });
  assert.deepEqual(premise.map(({ id }) => id), [
    'wiring', 'switch-usb', 'switch-provisioning', 'registration', 'node-accounts', 'baseline', 'switch-save',
  ]);
  assert.ok([...cloud, ...premise].every(({ certification }) => typeof certification === 'string' && certification.length > 0));
});

test('a missed required endpoint setting blocks readiness even when all steps are confirmed', () => {
  const items = prerequisites({ registration: 'cloud', topology: 'two-way', schedulerPanels: false });
  const confirmations = new Set(items.map(({ id }) => id));
  const codec = { macroMode: 'On', httpClientMode: 'On', httpClientTrust: true, cameraMode: 'Auto' };
  assert.equal(baselineEvidence(codec).state, 'verified');
  assert.equal(baselineEvidence({ ...codec, cameraMode: null }).state, 'unavailable');
  assert.equal(baselineEvidence({ ...codec, cameraMode: null, macroMode: 'Off' }).state, 'failed');
  assert.deepEqual(prerequisiteProgress(items, confirmations, { ...codec, httpClientTrust: false }), {
    confirmed: items.length,
    total: items.length,
    blocked: true,
  });
});

test('resource links follow the registration path, topology and supported switch model', () => {
  assert.match(installationGuide('cloud').href, /CloudInstallationGuide\.pdf$/);
  assert.match(installationGuide('premise').href, /PremiseInstallationGuide\.pdf$/);
  assert.ok(supportedSwitches('two-way').some(([model]) => model === 'C9200CX-8P'));
  assert.ok(supportedSwitches('three-way').every(([model]) => model !== 'C9200CX-8P'));
  const threeWay = prerequisites({
    registration: 'premise',
    topology: 'three-way',
    schedulerPanels: true,
    switchModel: 'C9200CX-12P',
  });
  assert.match(threeWay.find(({ id }) => id === 'wiring').links[0].href, /#three-way-wiring-diagrams$/);
  assert.match(threeWay.find(({ id }) => id === 'switch-usb').links[0].href, /\/3Way\/C9200CX-12P\/ciscortr\.cfg$/);
});

test('guides and prerequisite files follow the verified release revision', () => {
  const ref = '699ef83ba13dc88f13eaf4e062f1d880d9a412c9';
  assert.ok(installationGuide('cloud', ref).href.endsWith('/' + ref + '/CloudInstallationGuide.pdf'));
  const items = prerequisites({ registration: 'cloud', topology: 'two-way', switchModel: 'C9200CX-8P', prerequisiteRef: ref });
  const roomLinks = items.filter(({ id }) => ['wiring', 'switch-usb'].includes(id)).flatMap(({ links }) => links);
  assert.equal(roomLinks.length, 3);
  assert.ok(roomLinks.every(({ href }) => href.includes('/blob/' + ref + '/')));
});

test('switch-dependent confirmations stay locked until their required steps are complete', () => {
  const items = prerequisites({ registration: 'cloud', topology: 'two-way', schedulerPanels: true });
  const item = (id) => items.find((candidate) => candidate.id === id);
  const confirmed = new Set();
  assert.match(prerequisiteDependency(item('switch-usb'), items, confirmed, ''), /Select the Catalyst switch/);
  assert.equal(prerequisiteDependency(item('wiring'), items, confirmed, ''), '');
  assert.equal(prerequisiteDependency(item('switch-usb'), items, confirmed, 'C9200CX-8P'), '');
  assert.match(prerequisiteDependency(item('switch-provisioning'), items, confirmed, 'C9200CX-8P'), /Prepare the switch USB drive/);
  confirmed.add('switch-usb');
  assert.equal(prerequisiteDependency(item('switch-provisioning'), items, confirmed, 'C9200CX-8P'), '');

  const previous = new Set(items.map(({ id }) => id));
  previous.delete('switch-usb');
  removeBlockedConfirmations(items, previous, 'C9200CX-8P');
  assert.deepEqual([...previous], ['wiring', 'cloud-template']);
});
