import assert from 'node:assert/strict';
import test from 'node:test';

import { createWebexApi, sameWebexTarget } from '../src/webex/api.js';

function videoDevice(id, platform, overrides = {}) {
  return {
    id, displayName: id, devicePlatform: platform, serial: 'CODEC-' + id, ip: '192.0.2.10',
    connectionStatus: 'connected', type: 'roomdesk', product: 'Codec Pro', permissions: ['xapi'], ...overrides,
  };
}

test('lists other video platforms while limiting roles to the selected Software Experience', async (t) => {
  const cisco = videoDevice('Cisco', 'cisco');
  const devices = [
    cisco,
    videoDevice('Cisco offline', 'cisco', { connectionStatus: 'offline' }),
    videoDevice('Teams plural', 'microsoftTeamsRooms'),
    videoDevice('Teams singular', 'microsoftTeamsRoom'),
    videoDevice('Teams without xAPI', 'microsoftTeamsRooms', { permissions: [] }),
    videoDevice('Zoom', 'zoomRooms'),
    videoDevice('Zoom without management', 'zoomRooms', { permissions: [], ip: '', serial: '' }),
    videoDevice('Excluded phone', 'cisco', { type: 'phone' }),
    videoDevice('Excluded platform', 'unknown'),
  ];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === '/webex/api/v1/devices?max=100') return Response.json({ items: devices });
    assert.equal(url, '/webex/api/v1/devices/Cisco');
    return Response.json({ ...cisco, devicePlatform: 'microsoftTeamsRooms' });
  });

  const api = createWebexApi({ accessToken: () => 'fixture-token' }, { local: true });
  const rolesByDevice = async (experience) => {
    const { devices } = await api.inventory(experience);
    return Object.fromEntries(devices.map(({ id, selectable }) => [id, selectable]));
  };

  assert.deepEqual(await rolesByDevice('cisco'), {
    Cisco: true,
    'Cisco offline': false,
    'Teams plural': false,
    'Teams singular': false,
    'Teams without xAPI': false,
    Zoom: false,
    'Zoom without management': false,
  });
  assert.deepEqual(await rolesByDevice('mtr'), {
    Cisco: false,
    'Cisco offline': false,
    'Teams plural': true,
    'Teams singular': true,
    Zoom: false,
    'Zoom without management': false,
  });

  const { devices: ciscoInventory } = await api.inventory('cisco');
  const selected = ciscoInventory.find(({ id }) => id === cisco.id);
  assert.equal(sameWebexTarget(await api.deviceDetails(cisco.id), selected), false);
});
