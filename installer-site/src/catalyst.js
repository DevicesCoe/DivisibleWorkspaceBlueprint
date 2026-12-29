const hardwarePath = 'data/Cisco-IOS-XE-device-hardware-oper:device-hardware-data';
const nativePath = 'data/Cisco-IOS-XE-native:native';
const interfacesPath = nativePath + '/interface/GigabitEthernet';
export const catalystSavePath = 'operations/cisco-ia:save-config';
export const catalystRestconfBase = 'https://169.254.1.254/restconf/';
export const catalystReadPaths = Object.freeze([hardwarePath, nativePath + '?fields=hostname%3Binterface%2FVlan', interfacesPath]);
export const expectedCatalystHostname = 'dws-switch';

export function iosXeCompatible(value) {
  const match = typeof value === 'string' && /^(\d+)\.(\d+)(?:\.\d+)?[a-z]?$/i.exec(value);
  if (!match) return null;
  const [major, minor] = match.slice(1).map(Number);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  return major > 17 || (major === 17 && minor >= 15);
}

function decode(response, key) {
  if (response?.status !== 200 || typeof response.body !== 'string') return null;
  try { return JSON.parse(response.body)?.[key] ?? null; } catch { return null; }
}

export async function inspectCatalyst(session, credentials, room) {
  const [hardwareResponse, nativeResponse, interfacesResponse] = await Promise.all(catalystReadPaths.map((path) =>
    session.catalystRequest('Get', path, credentials)));
  const hardware = decode(hardwareResponse, 'Cisco-IOS-XE-device-hardware-oper:device-hardware-data')?.['device-hardware'];
  const inventory = hardware?.['device-inventory'];
  const chassis = Array.isArray(inventory) ? inventory[0] : null;
  const model = chassis?.['part-number'];
  const serial = chassis?.['serial-number'];
  const software = hardware?.['device-system-data']?.['software-version'];
  const version = typeof software === 'string' && software.match(/\bVersion\s+([^,\s]+)/i)?.[1];
  const versionSupported = iosXeCompatible(version);
  const native = decode(nativeResponse, 'Cisco-IOS-XE-native:native');
  const ports = decode(interfacesResponse, 'Cisco-IOS-XE-native:GigabitEthernet');
  if (!model || !serial || versionSupported === null || !native?.hostname || !Array.isArray(ports) ||
      !Array.isArray(native.interface?.Vlan)) {
    return { state: 'unavailable', message: 'Could not verify the Catalyst through the Primary Codec. Verify the username and password details and retry.' };
  }

  const issues = [];
  const hostnameMatches = native.hostname === expectedCatalystHostname;
  if (!hostnameMatches) issues.push('The Catalyst hostname must be ' + expectedCatalystHostname + '.');
  if (model !== room.switchModel && !model.startsWith(room.switchModel + '-')) issues.push('The observed model ' + model + ' differs from the selected Catalyst.');
  if (!versionSupported) issues.push('The installed IOS XE version is below 17.15.');
  const vlan100 = native.interface.Vlan.find(({ name }) => Number(name) === 100);
  const managementVlanMatches = vlan100?.ip?.address?.primary?.address === '169.254.1.254' &&
    vlan100?.ip?.address?.primary?.mask === '255.255.255.0';
  if (!managementVlanMatches) issues.push('VLAN 100 must have 169.254.1.254/24.');
  const totalPorts = Number(room.switchModel.match(/-(\d+)P$/)?.[1]);
  const roomCount = room.topology === 'three-way' ? 3 : 2;
  const portsPerRoom = totalPorts / roomCount;
  const portsByName = new Map(ports.map((port) => [port.name, port]));
  const mismatches = [];
  for (let i = 1; i <= totalPorts; i += 1) {
    const record = portsByName.get('1/0/' + i);
    const port = record?.['switchport-config']?.switchport ?? record?.switchport;
    const access = port?.['Cisco-IOS-XE-switch:access'] ?? port?.access;
    const mode = port?.['Cisco-IOS-XE-switch:mode'] ?? port?.mode;
    const expected = (Math.floor((i - 1) / portsPerRoom) + 1) * 100;
    if (Number(access?.vlan?.vlan ?? access?.vlan) !== expected || !Object.hasOwn(mode ?? {}, 'access')) {
      mismatches.push(String(i));
    }
  }
  if (mismatches.length) issues.push('Access mode or room VLAN is incorrect on port(s) ' + mismatches.join(', ') + '.');
  const checks = { hostname: hostnameMatches, iosXeVersion: versionSupported, vlans: managementVlanMatches && !mismatches.length };
  const details = { model, serial, hostname: native.hostname, version, checks };
  return issues.length ? { ...details, state: 'failed', message: issues.join(' ') +
    ' Repeat USB provisioning.' }
    : { ...details, state: 'verified', message: details.hostname + ' · ' + model + ' · IOS XE ' + details.version + ' · Room VLANs verified.' };
}

export async function persistCatalyst(session, credentials, room, expected, signal) {
  const fresh = await inspectCatalyst(session, credentials, room);
  if (fresh.state !== 'verified' || fresh.serial !== expected.serial || fresh.hostname !== expected.hostname ||
      fresh.model !== expected.model || fresh.version !== expected.version) {
    throw new Error('The Catalyst check changed. Review the running configuration again.');
  }
  signal?.throwIfAborted();
  const result = await session.catalystRequest('Post', catalystSavePath, credentials, '{}');
  // RoomOS can complete the command without returning an HTTP status code.
  if (!result || (result.status != null && !(result.status >= 200 && result.status < 300))) {
    throw new Error('Could not save the Catalyst startup configuration.');
  }
  signal?.throwIfAborted();
  const observed = await inspectCatalyst(session, credentials, room);
  if (observed.state !== 'verified' || observed.serial !== fresh.serial || observed.hostname !== fresh.hostname ||
      observed.model !== fresh.model || observed.version !== fresh.version) {
    throw new Error('Could not recheck the same Catalyst configuration after the save.');
  }
  return observed;
}
