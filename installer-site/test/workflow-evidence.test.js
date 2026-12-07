import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMacroCapacity } from '../src/capacity.js';
import { inspectCatalyst, persistCatalyst } from '../src/catalyst.js';
import { initializationEvidence, logEntries, nextLogOffset, roomStateScenarios } from '../src/deployment-evidence.js';

test('counts inactive UTF-8 source but replaces planned names and activation states', async () => {
  const saved = {
    DWS_Core: { source: 'x'.repeat(2 * 1024 * 1024), active: true },
    inactive: { source: '⏯', active: false },
  };
  const inventory = Object.entries(saved).map(([name, { active }]) => ({ name, active }));
  const session = { readMacro: async (name) => saved[name] };
  const result = await checkMacroCapacity(session, inventory, [{ name: 'DWS_Core.js', active: true, content: 'é' }]);
  assert.equal(result.state, 'verified');
  assert.equal(result.totalBytes, 5);
  assert.equal(result.storedCount, 2);
  assert.deepEqual(result.activeNames, ['DWS_Core']);
  assert.equal((await checkMacroCapacity(session, inventory, [])).state, 'failed');
  assert.equal((await checkMacroCapacity(session, [...inventory, { name: 'missing', active: false }], [])).state, 'unavailable');
  const planned = Array.from({ length: 11 }, (_, i) => ({ name: 'DWS_' + i, active: true, content: '0' }));
  assert.equal((await checkMacroCapacity(session, [], planned)).state, 'failed');
});

test('initialization verification requires complete log evidence at the captured offset', () => {
  const raw = [{ Offset: 20, Message: 'DWS: Starting up as Primary Node.' },
    { Offset: 22, Message: 'DWS: Initialization complete.' }];
  const entries = logEntries({ Line: raw });
  assert.equal(nextLogOffset(entries), 23);
  assert.equal(initializationEvidence(entries, 20, false), 'verified');
  assert.equal(initializationEvidence(entries, 21, false), 'unavailable');
  assert.equal(initializationEvidence(logEntries({ Line: [...raw, {
    Offset: 23, Level: 'Error', Source: 'DWS_Core', Message: 'Startup failed',
  }] }), 20, false), 'failed');
  assert.equal(nextLogOffset(logEntries({ Line: [{ Offset: 'unknown' }] })), null);
  assert.deepEqual(roomStateScenarios(true).map(({ expected }) => expected), [
    ['Combined Node1', 'Combined', 'Split'], ['Split', 'Split', 'Split'],
    ['Combined Node2', 'Split', 'Combined'], ['Split', 'Split', 'Split'],
    ['Combined All', 'Combined', 'Combined'], ['Split', 'Split', 'Split'],
  ]);
});

test('Catalyst save requires the same chassis and verified switch port layout', async () => {
  const room = { topology: 'two-way', switchModel: 'C9200CX-8P' };
  let serial = 'switch-1';
  let correct = true;
  let saved = 0;
  const session = {
    async catalystRequest(method, path) {
      if (method === 'Post') { saved += 1; return { status: 204 }; }
      let body;
      if (path.includes('device-hardware-data')) body = {
        'Cisco-IOS-XE-device-hardware-oper:device-hardware-data': { 'device-hardware': {
          'device-inventory': [{ 'part-number': 'C9200CX-8P-2X2G-E', 'serial-number': serial }],
          'device-system-data': { 'software-version': 'Cisco IOS XE Software, Version 17.15.1' },
        } },
      };
      else if (path.includes('/interface/GigabitEthernet')) body = {
        'Cisco-IOS-XE-native:GigabitEthernet': Array.from({ length: 8 }, (_, i) => ({
          name: '1/0/' + (i + 1), 'switchport-config': { switchport: {
            'Cisco-IOS-XE-switch:access': { vlan: { vlan: correct && i >= 4 ? 200 : 100 } },
            'Cisco-IOS-XE-switch:mode': { access: [null] },
          } },
        })),
      };
      else body = { 'Cisco-IOS-XE-native:native': { hostname: 'dws-switch',
        interface: { Vlan: [{ name: 100, ip: { address: { primary: { address: '169.254.1.254', mask: '255.255.255.0' } } } }] } } };
      return { status: 200, body: JSON.stringify(body) };
    },
  };
  const reviewed = await inspectCatalyst(session, {}, room);
  assert.equal(reviewed.state, 'verified');
  serial = 'switch-2';
  await assert.rejects(persistCatalyst(session, {}, room, reviewed), /changed/);
  serial = 'switch-1';
  correct = false;
  await assert.rejects(persistCatalyst(session, {}, room, reviewed), /changed/);
  assert.equal(saved, 0);
  correct = true;
  assert.equal((await persistCatalyst(session, {}, room, reviewed)).state, 'verified');
  assert.equal(saved, 1);
});
