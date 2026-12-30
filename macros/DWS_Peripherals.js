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
 * Primary peripheral verification for the Divisible Workspace Blueprint.
 * Each transition owns its inventory. Workspace owns polling, timeouts and completion.
 * @module DWS_Peripherals
 */

import { readXMLRecords } from './DWS_Communication';

/**
 * @typedef {object} ExpectedDevice
 * @property {string} id Microphone serial number or Navigator ID.
 * @property {string} role Microphone, Controller or Scheduler.
 * @property {number} target Zero for the Primary or the destination Node number.
 * @property {string} label Safe progress label.
 * @property {number} attempts Role changes requested during this mismatch.
 * @property {number} nextAttempt Earliest retry in milliseconds since epoch.
 */

/**
 * @typedef {object} Inventory
 * @property {ExpectedDevice[]} devices Installed devices in recovery order.
 * @property {number} foundMics Verified microphones in the latest observation.
 * @property {number} foundNavs Verified Navigators in the latest observation.
 * @property {string[]} pending Missing or conflicting evidence.
 */

/**
 * @param {string} xml Node status response.
 * @returns {object[]|undefined} Exact device records or no usable evidence.
 */
function readInventoryRecords(xml) {
  const path = 'Status/Peripherals/ConnectedDevice';
  const records = readXMLRecords(xml, { [path]: ['Status', 'Type', 'SerialNumber', 'ID', 'Role', 'NetworkAddress'] });
  if (records && records[path].length) return records[path];
}

/**
 * @param {string} xml Node configuration response.
 * @returns {boolean} Whether exactly one profile requires a touch controller.
 * @roomosxapi https://roomos.cisco.com/xapi/Configuration.Peripherals.Profile.TouchPanels/
 */
function isMinimumPanelVerified(xml) {
  const path = 'Configuration/Peripherals/Profile';
  const records = readXMLRecords(xml, { [path]: ['TouchPanels'] });
  return !!records && records[path].length === 1 && records[path][0].TouchPanels === 'Minimum1';
}

/**
 * @param {object[]} devices Local or remote inventory.
 * @returns {boolean} Whether connected microphone and Navigator identities can be checked.
 */
export function usableInventory(devices) {
  return Array.isArray(devices) && devices.every(device => {
    if (!device || !device.Type || !device.Status) return false;
    if (!['AudioMicrophone', 'TouchPanel', 'RoomScheduler'].includes(device.Type)) return true;
    if (device.Status === 'LostConnection' || device.Status === 'Disconnected') return true;
    if (device.Status !== 'Connected') return false;
    const id = device.Type === 'AudioMicrophone' ? device.SerialNumber : device.ID;
    return typeof id === 'string' && id.trim();
  });
}

/**
 * @param {object} device Unique connected Navigator at the destination.
 * @param {string} role Required Controller or Scheduler role.
 * @returns {boolean} Whether the observed device has the requested role.
 */
function isNavigatorVerified(device, role) {
  if (role === 'Controller') return device.Type === 'TouchPanel' && device.Role === 'Controller';
  return device.Role === 'Scheduler' || device.Role === 'RoomScheduler' ||
    (device.Type === 'RoomScheduler' && !device.Role);
}

/**
 * @param {object} dependencies Primary runtime dependencies.
 * @param {object} dependencies.config Installed microphone and Navigator assignments.
 * @param {function():Promise<object[]>} dependencies.readPrimary Read the current Primary inventory.
 * @param {function(number,string):Promise<string|undefined>} dependencies.readNodeXML Authenticated Node read.
 * @param {function():boolean} dependencies.hasEthernetPresenter Whether a stationary presenter must stay local.
 * @param {function(object):Promise<void>} dependencies.configureNavigator Checked Primary role change.
 * @returns {object} Inventory planning, read-only verification and active migration polling.
 */
export function createPeripherals({ config, readPrimary, readNodeXML, hasEthernetPresenter, configureNavigator }) {
  /**
   * @param {number[]} nodes Ordered participating Nodes only.
   * @param {boolean} combining True for Peripheral Migration, false for Peripheral Restoration.
   * @returns {Inventory|undefined} New progress record or undefined for missing or duplicate identities.
   */
  function expectedPeripherals(nodes, combining) {
    const devices = [];
    /**
     * @param {string} id Installed serial number or Navigator ID.
     * @param {string} role Required device role.
     * @param {number} target Destination codec, zero for the Primary.
     * @param {string} label Progress label without the device identifier.
     * @returns {void}
     */
    function add(id, role, target, label) {
      devices.push({ id, role, target, label, attempts: 0, nextAttempt: 0 });
    }
    if (!Array.isArray(config.PRIMARY_MICS)) return;
    config.PRIMARY_MICS.forEach((id, i) => add(id, 'Microphone', 0, 'Primary microphone ' + (i + 1)));
    for (const node of nodes) {
      const prefix = 'NODE' + node;
      const label = 'Node ' + node + ' ';
      const mics = config[prefix + '_MICS'];
      if (!Array.isArray(mics) || !mics.length) return;
      const target = combining ? 0 : node;
      mics.forEach((id, i) => add(id, 'Microphone', target, label + 'microphone ' + (i + 1)));
      const roomOS = config.OS_MODE === 'RoomOS';
      add(config[prefix + '_NAV_CONTROL'], 'Controller', roomOS ? target : node, label + 'Controller');
      const scheduler = config[prefix + '_NAV_SCHEDULER'];
      if (roomOS && scheduler) add(scheduler, 'Scheduler', target, label + 'Scheduler');
    }
    const ids = new Set();
    for (const device of devices) {
      if (typeof device.id !== 'string' || !device.id || device.id !== device.id.trim() || /^(undefined|null)$/i.test(device.id)) return;
      const key = device.id.toUpperCase();
      if (ids.has(key)) return;
      ids.add(key);
    }
    return { devices, foundMics: 0, foundNavs: 0, pending: [] };
  }

  /**
   * Refresh progress without issuing commands. Incomplete inventories cannot prove a departure.
   * @param {object} request Frozen transition request with action and ordered nodes.
   * @param {Inventory} inventory Progress for this transition.
   * @returns {Promise<ExpectedDevice[]|undefined>} Unique Primary role mismatches or undefined for unavailable inventories.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Peripherals.ConnectedDevice/
   */
  async function observeMigration({ nodes, action }, inventory) {
    const repairs = [];
    inventory.pending = [];
    inventory.foundMics = 0;
    inventory.foundNavs = 0;
    const rooms = [0, ...nodes];
    const snapshots = await Promise.all(rooms.map(async room => {
      try {
        const devices = room ? readInventoryRecords(await readNodeXML(room, '/Status/Peripherals')) :
          await readPrimary();
        return { room, devices };
      } catch (error) {
        return { room };
      }
    }));
    for (const { room, devices } of snapshots) {
      if (!usableInventory(devices)) inventory.pending.push((room ? 'Node ' + room : 'Primary') + ' inventory unavailable');
    }
    if (inventory.pending.length) return;

    for (const expected of inventory.devices) {
      const matches = [];
      const mic = expected.role === 'Microphone';
      for (const { room, devices } of snapshots) {
        for (const device of devices) {
          if (device.Status !== 'Connected') continue;
          const match = mic ? device.Type === 'AudioMicrophone' && device.SerialNumber === expected.id :
            (device.Type === 'TouchPanel' || device.Type === 'RoomScheduler') && device.ID === expected.id;
          if (match) matches.push({ room, device });
        }
      }
      if (matches.length !== 1 || matches[0].room !== expected.target) {
        const reason = !matches.length ? 'missing' : matches.length > 1 ? 'duplicated' : 'on wrong codec';
        inventory.pending.push(expected.label + ' ' + reason);
      } else if (mic) {
        inventory.foundMics++;
      } else if (isNavigatorVerified(matches[0].device, expected.role)) {
        inventory.foundNavs++;
      } else {
        inventory.pending.push(expected.label + ' role unverified');
        if (action === 'Combine' && expected.target === 0) repairs.push(expected);
      }
    }
    if (action === 'Split' && hasEthernetPresenter() && snapshots.some(snapshot =>
        snapshot.room && snapshot.devices.some(device => device.Type === 'AudioMicrophone' &&
          device.Status === 'Connected' && device.SerialNumber === config.PRESENTER_MIC))) {
      inventory.pending.push('Presenter microphone on wrong codec');
    }
    if (action === 'Split' && !inventory.pending.length) {
      const profiles = await Promise.all(nodes.map(node => readNodeXML(node, '/Configuration/Peripherals/Profile/TouchPanels')));
      profiles.forEach((xml, index) => {
        if (!isMinimumPanelVerified(xml)) {
          inventory.pending.push('Node ' + nodes[index] + ' Touch Panel requirement unverified');
        }
      });
    }
    return repairs;
  }

  /**
   * @param {object} operation Current transition.
   * @returns {Promise<boolean>} One fresh observation for verification alone. Never requests a repair.
   */
  async function checkMigration({ request, inventory }) {
    await observeMigration(request, inventory);
    return !inventory.pending.length;
  }

  /**
   * A staged target already passed two observations. After a failed recheck,
   * rebuild that evidence before allowing a panel repair.
   * @param {object} operation Staged transition awaiting Retry Controls.
   * @returns {Promise<boolean>} False if either required observation is incomplete.
   */
  async function verifyStagedMigration(operation) {
    if (operation.inventory.pending.length && !(await checkMigration(operation))) return false;
    return checkMigration(operation);
  }

  /**
   * Active polling may correct Primary roles. Only a later inventory can confirm a change.
   * @param {object} operation Current transition.
   * @returns {Promise<boolean>} Whether all devices were verified before any repair.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Peripherals.TouchPanel.Configure/
   */
  async function pollMigration({ request, inventory }) {
    const repairs = await observeMigration(request, inventory);
    if (!repairs) return false;
    // Verification alone must never reset the cooldown or replenish the retry budget.
    for (const expected of inventory.devices) {
      if (!repairs.includes(expected)) {
        expected.attempts = 0;
        expected.nextAttempt = 0;
        continue;
      }
      if (expected.attempts >= 3 || Date.now() < expected.nextAttempt) continue;
      expected.attempts++;
      expected.nextAttempt = Date.now() + 15000;
      const controller = expected.role === 'Controller';
      try {
        await configureNavigator({
          ID: expected.id, Location: controller ? 'InsideRoom' : 'OutsideRoom',
          Mode: controller ? 'Controller' : 'RoomScheduler'
        });
      } catch (error) {
        console.warn('DWS: Could not configure ' + expected.label);
      }
    }
    return !inventory.pending.length;
  }

  /** Read both live tables from the same Node over its existing authenticated connection. */
  async function nodeNetwork(node) {
    const [inventory, network] = await Promise.all([
      readNodeXML(node, '/Status/Peripherals'), readNodeXML(node, '/Status/InternalNetwork')
    ]);
    const path = 'Status/InternalNetwork/Device';
    const rows = readXMLRecords(network, {
      [path]: ['@item', 'ChassisId', 'DeviceType', 'DiscoveryProtocol', 'Address/IPv4', 'Uplink/ConnectedVia', 'Uplink/PortId']
    });
    return { devices: readInventoryRecords(inventory), links: rows && rows[path].map(row => ({
      ...row, Address: { IPv4: row['Address/IPv4'] },
      Uplink: row.Uplink === undefined ? undefined :
        { ConnectedVia: row['Uplink/ConnectedVia'], PortId: row['Uplink/PortId'] }
    })) };
  }

  return { nodeNetwork, expectedPeripherals, checkMigration, verifyStagedMigration, pollMigration };
}
