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

/**
 * Shared RoomOS migration checks. Only the source codec can boot its devices.
 * The Primary owns VLAN membership and the cross-codec conflict decision.
 * @module DWS_Navigator
 */

function mac(value) {
  if (typeof value !== 'string' || !/^([a-f\d]{2}:){5}[a-f\d]{2}$/i.test(value)) throw Error('Invalid peripheral ID');
  return value.toLowerCase();
}

function requireEvidence(valid) {
  if (!valid) throw Error('Peripheral network evidence incomplete');
}

const isPanel = type => type === 'TouchPanel' || type === 'RoomScheduler';
const movable = type => isPanel(type) || type === 'AudioMicrophone' || type === 'AudioLoudspeaker';
const address = ip => typeof ip === 'string' && /^169\.254\.1\.[1-9]\d{0,2}$/.test(ip) && Number(ip.split('.')[3]) < 254;

/**
 * Join the two live tables by MAC. ConnectedVia references the switch item in
 * this codec's table. LLDP neighbors directly on the codec reserve IPs only.
 * @param {object} tables Peripheral and internal network status.
 * @param {number} room Source codec number, zero for the Primary.
 * @param {object[]} departures Boot targets allowed to retain a disconnected link.
 * @returns {object[]} Connected devices after accounting for every link.
 * @roomosxapi https://roomos.cisco.com/xapi/Status.InternalNetwork.Device/
 * @roomosxapi https://roomos.cisco.com/xapi/Status.Peripherals.ConnectedDevice/
 */
function inventory({ devices, links }, room, departures = []) {
  requireEvidence(Array.isArray(devices) && Array.isArray(links));
  const switches = links.filter(link => link.DeviceType === 'Switch');
  requireEvidence(switches.length === 1 && switches[0].Address.IPv4 === '169.254.1.254' &&
    /^\d+$/.test(String(switches[0].id)) && new Set(links.map(link => String(link.id))).size === links.length);
  const rows = [];
  const retained = new Set();
  for (const device of devices) {
    requireEvidence(device && device.Type && ['Connected', 'LostConnection', 'Disconnected'].includes(device.Status));
    // RoomOS can report LostConnection while InternalNetwork still lists the
    // original uplink. Account for it only during the post-Boot departure check.
    const departure = device.Status !== 'Connected' && departures.find(row =>
      row.room === room && row.id === String(device.ID).toLowerCase());
    if (device.Status !== 'Connected' && !departure) continue;
    const ip = device.NetworkAddress;
    if (device.Type === 'ControlSystem' && ip === '169.254.1.254') continue;
    if (!ip && !movable(device.Type) && device.Type !== 'Camera') continue;
    const id = mac(device.ID);
    const matches = links.filter(link => link.DeviceType === 'Peripheral' && mac(link.ChassisId) === id);
    if (departure && !matches.length) continue;
    requireEvidence(matches.length === 1 && address(ip) && matches[0].Address.IPv4 === ip &&
      !rows.some(row => row.ip === ip || row.id === id));
    const link = matches[0];
    let port = 0;
    if (link.Uplink) {
      const match = /^GigabitEthernet1\/0\/([1-9]\d?)$/.exec(link.Uplink.PortId);
      requireEvidence(match && link.DiscoveryProtocol === 'Internal' &&
        String(link.Uplink.ConnectedVia) === String(switches[0].id));
      port = Number(match[1]);
    } else {
      requireEvidence(link.DiscoveryProtocol === 'LLDP');
    }
    const serial = device.SerialNumber;
    requireEvidence(typeof serial === 'string' && /^[\w-]+$/.test(serial));
    if (departure) {
      requireEvidence(departure.serial === serial && departure.type === device.Type &&
        departure.ip === ip && departure.port === port);
      retained.add(id);
    }
    rows.push({ id, serial, ip, room, port, type: device.Type });
  }
  // An unpaired or unidentified link can still own an address on this VLAN.
  requireEvidence(links.length === rows.length + 1);
  return rows.filter(row => !retained.has(row.id));
}

/** Create an owner-local reader and a single-use, explicitly addressed Boot operation. */
export function createNavigator(xapi, config) {
  const enabled = config.OS_MODE === 'RoomOS' && config.NAV_MANAGEMENT === 'ConditionalBoot';

  function panels(node) {
    const prefix = node ? 'NODE' + node + '_' : '';
    return ['NAV_CONTROL', 'NAV_SCHEDULER'].filter(key => key === 'NAV_CONTROL' || config[prefix + key]).map(key => {
      const serial = config[prefix + key + '_SERIAL'];
      requireEvidence(typeof serial === 'string' && /^[\w-]+$/.test(serial));
      return { id: mac(config[prefix + key]), serial };
    });
  }

  function assignment(node) {
    return panels(node).map(panel => panel.serial).join(',');
  }

  async function local() {
    const [devices, links] = await Promise.all([
      xapi.Status.Peripherals.ConnectedDevice.get(), xapi.Status.InternalNetwork.Device.get()
    ]);
    return { devices, links };
  }

  /** Read all participating codecs, allowing retained links only for the supplied Boot targets. */
  async function snapshot(nodes, readNode, departures) {
    const rooms = [0, ...nodes];
    const tables = await Promise.all(rooms.map(room => room ? readNode(room) : local()));
    const rows = [];
    tables.forEach((table, index) => rows.push(...inventory(table, rooms[index], departures)));
    requireEvidence(new Set(rows.map(row => row.id)).size === rows.length &&
      new Set(rows.map(row => row.serial)).size === rows.length);
    return rows;
  }

  // Persist the original addresses and port ownership. Rebuild the decision on
  // recovery, but never dispatch a command from a saved record.
  function plan(rows, request, groups) {
    const combining = request.action === 'Combine';
    const { nodes } = request;
    requireEvidence(Array.isArray(rows) && rows.length && groups.length === nodes.length &&
      new Set(rows.map(row => row.id)).size === rows.length &&
      new Set(rows.map(row => row.serial)).size === rows.length);
    const records = rows.map(row => {
      const { id, serial, room, type, port, ip } = row;
      requireEvidence(mac(id) === id && typeof serial === 'string' && /^[\w-]+$/.test(serial) &&
        (room === 0 || nodes.includes(room)) && Number.isInteger(port) && port >= 0 && address(ip) &&
        !rows.some(other => other !== row && other.room === room && other.ip === ip));
      const index = groups.findIndex(group => group.ports.includes(port));
      const node = nodes[index];
      const target = index < 0 ? room : combining ? 0 : node;
      if (index >= 0) {
        requireEvidence(room === (combining ? node : 0) && movable(type));
        if (isPanel(type)) requireEvidence(panels(node).some(panel => panel.id === id && panel.serial === serial));
        if (type === 'AudioMicrophone') requireEvidence(config['NODE' + node + '_MICS'].includes(serial));
      }
      return { id, serial, room, type, port, ip, target };
    });
    nodes.forEach((node, index) => {
      const moves = records.filter(row => groups[index].ports.includes(row.port));
      for (const panel of panels(node)) {
        requireEvidence(moves.some(row => row.id === panel.id && row.serial === panel.serial && isPanel(row.type)));
      }
      for (const serial of config['NODE' + node + '_MICS']) {
        requireEvidence(moves.some(row => row.type === 'AudioMicrophone' && row.serial === serial));
      }
    });
    for (const row of records) {
      row.boot = row.room !== row.target && records.some(other =>
        other.id !== row.id && other.target === row.target && other.ip === row.ip);
    }
    return records;
  }

  /** Compare all expected identities, including shared-port speakers and stationary neighbors. */
  function matches(records, rows, stage) {
    const expected = records.filter(row => stage !== 'departed' || !row.boot);
    const destination = stage === 'destination';
    return rows.length === expected.length && expected.every(row => rows.some(live =>
      row.id === live.id && row.serial === live.serial && row.port === live.port &&
      (row.type === live.type || (isPanel(row.type) && isPanel(live.type))) &&
      live.room === (destination ? row.target : row.room) && (destination || stage === 'restored' || live.ip === row.ip)));
  }

  // Only a locally observed, matching MAC / serial / port / address tuple can be selected.
  function selector(row) {
    return [row.id.replace(/:/g, ''), row.serial, row.port, row.ip.split('.')[3]].join('.');
  }

  /**
   * Re-read the local topology immediately before dispatch. Never drop the ID
   * argument or retry an uncertain response. ID is optional in RoomOS.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Peripherals.Boot/
   */
  async function boot(selection, ports, authorize) {
    try {
      const rows = inventory(await local(), 0);
      const selected = rows.filter(row => row.port && ports.includes(row.port) &&
        movable(row.type) && selection.includes(selector(row)));
      if (!enabled || !selection.length || selected.length !== selection.length ||
          !selection.every(key => selected.some(row => selector(row) === key))) return false;
      if (config.BOOT_PORTS && selected.some(row => isPanel(row.type) &&
          !panels().some(panel => panel.id === row.id && panel.serial === row.serial))) return false;
      if (!await authorize()) return false;
      const results = await Promise.all(selected.map(row => xapi.Command.Peripherals.Boot({ ID: mac(row.id) })));
      return results.every(result => result && result.status === 'OK');
    } catch (error) {
      return false;
    }
  }

  return { enabled, assignment, snapshot, plan, matches, selector, boot };
}
