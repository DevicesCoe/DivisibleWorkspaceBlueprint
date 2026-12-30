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
 * Primary Link-Local Switch operations for the Divisible Workspace Blueprint.
 * Core owns the reporting timer. Workspace authorizes each write.
 * @module DWS_Switch
 */

/**
 * Movable access ports by installer switch key. The last port of each room
 * block stays on its home VLAN for the codec.
 * @type {Record<string, {TWO_WAY:number[], NODE1?:number[], NODE2?:number[]}>}
 */
export const DWS_SWITCH_PORTS = {
  __proto__: null,
  '8 Port':  { TWO_WAY: [5, 6, 7] },
  '12 Port': { TWO_WAY: [7, 8, 9, 10, 11],
               NODE1: [5, 6, 7],
               NODE2: [9, 10, 11] },
  '24 Port': { TWO_WAY: [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23],
               NODE1: [9, 10, 11, 12, 13, 14, 15],
               NODE2: [17, 18, 19, 20, 21, 22, 23] },
  '48 Port': { TWO_WAY: [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47],
               NODE1: [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31],
               NODE2: [33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47] },
};

/**
 * @typedef {object} PortGroup
 * @property {number[]} ports GigabitEthernet 1/0 port numbers for one participating Node.
 * @property {string} previous Access VLAN before the transition.
 * @property {string} target Requested access VLAN.
 */

/**
 * @typedef {object} SwitchResult
 * @property {boolean} [ok] True only after complete target readback.
 * @property {boolean} [cancelled] Initial authorization failed before any write.
 * @property {string} [reason] Safe explanation for a pending transition.
 */

/**
 * @param {PortGroup[]} groups Validated membership in checkpoint order.
 * @returns {object} RESTCONF interface collection for one PATCH.
 */
function buildVlanPayload(groups) {
  const interfaces = [];

  groups.forEach(({ ports, target }) => {
    ports.forEach(port => {
      interfaces.push({"name":`1/0/${port}`,"switchport-config":{"switchport":{"Cisco-IOS-XE-switch:access":{"vlan":{"vlan":target}}}}});
    });
  });

  return { "Cisco-IOS-XE-native:GigabitEthernet": interfaces };
}

/**
 * Require exactly one access VLAN per affected port, including both groups for Combined All.
 * @param {string} body RESTCONF interface collection as JSON.
 * @param {PortGroup[]} groups Nonempty requested membership.
 * @returns {'previous'|'target'|'unknown'} Mixed or incomplete evidence is unknown.
 * @throws {Error} Malformed responses are handled by the caller.
 */
function inspectVLANs(body, groups) {
  const records = JSON.parse(body)['Cisco-IOS-XE-native:GigabitEthernet'];
  if (!Array.isArray(records)) return 'unknown';
  let previous = true;
  let target = true;
  for (const group of groups) {
    for (const port of group.ports) {
      const matches = records.filter(record => record.name === '1/0/' + port);
      if (matches.length !== 1) return 'unknown';
      const record = matches[0];
      const switchport = (record['switchport-config'] || record).switchport || {};
      const mode = switchport['Cisco-IOS-XE-switch:mode'] || switchport.mode;
      if (mode && !Object.prototype.hasOwnProperty.call(mode, 'access')) return 'unknown';
      const access = switchport['Cisco-IOS-XE-switch:access'] || switchport.access;
      const vlan = access && access.vlan;
      const id = vlan && typeof vlan === 'object' ? vlan.vlan : vlan;
      if (typeof id !== 'number' && typeof id !== 'string') return 'unknown';
      const value = Number(id);
      if (value !== Number(group.previous)) previous = false;
      if (value !== Number(group.target)) target = false;
    }
  }
  return target ? 'target' : previous ? 'previous' : 'unknown';
}

/**
 * Create one switch service for the Primary runtime. Importing starts no work.
 * @param {object} dependencies
 * @param {object} dependencies.xapi RoomOS xAPI object.
 * @param {object} dependencies.config Generated Primary configuration.
 * @param {Function} dependencies.httpRequest Normalize HttpClient results and rejections.
 * @param {Function} dependencies.checkedResponse Reject explicit xAPI failures.
 * @param {Function} dependencies.retryDelay Wait for the backoff for a one-based attempt.
 * @param {number} dependencies.attempts Maximum PATCH attempts per request.
 * @returns {object} Topology, membership, observation, change and reporting operations.
 */
export function createSwitch({ xapi, config, httpRequest, checkedResponse, retryDelay, attempts }) {
  /** @returns {boolean} Whether this switch has a port map for the configured topology. */
  function supportsTopology() {
    const ports = DWS_SWITCH_PORTS[config.SWITCH_TYPE];
    return Boolean(ports && (config.NWAY === 'Two Way' ? ports.TWO_WAY :
      config.NWAY === 'Three Way' && ports.NODE1 && ports.NODE2));
  }

  /**
   * @param {number[]} nodes Participating Nodes, taken from the previous membership for Split.
   * @param {boolean} splitting Whether to return ports to their home VLANs.
   * @returns {PortGroup[]} Empty for invalid membership or unsupported topology.
   */
  function vlanGroups(nodes, splitting) {
    if (!supportsTopology() || nodes.some((node, index) => nodes.indexOf(node) !== index ||
        (node !== 1 && !(node === 2 && config.NWAY === 'Three Way')))) return [];
    const ports = DWS_SWITCH_PORTS[config.SWITCH_TYPE];
    return nodes.map(node => {
      const group = config.NWAY === 'Two Way' ? ports.TWO_WAY : ports['NODE' + node];
      const home = node === 1 ? config.NODE1_VLAN : config.NODE2_VLAN;
      return { ports: group, previous: splitting ? config.PRIMARY_VLAN : home, target: splitting ? home : config.PRIMARY_VLAN };
    });
  }

  /** @returns {object} Authenticated interface parameters with a five-second timeout. */
  function switchRequest() {
    return {
      Url: 'https://169.254.1.254/restconf/data/Cisco-IOS-XE-native:native/interface/GigabitEthernet',
      Header: [
        'Content-Type: application/yang-data+json',
        'Accept: application/yang-data+json',
        'Authorization: Basic ' + btoa(config.SWITCH_USERNAME + ':' + config.SWITCH_PASSWORD)
      ],
      Timeout: 5,
      AllowInsecureHTTPS: true,
      ResultBody: 'PlainText'
    };
  }

  /**
   * @param {object} request Frozen workspace request, reconstructed from state on restart.
   * @returns {Promise<'target'|'previous'|'unknown'>} Fresh evidence only. Never retries a write.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Get/
   */
  async function observedVLANs(request) {
    const groups = vlanGroups(request.nodes, request.action === 'Split');
    if (!groups.length) return 'unknown';
    const read = await httpRequest('Get', () => xapi.Command.HttpClient.Get(switchRequest()));
    if (!read.ok || read.status !== 200) return 'unknown';
    try {
      return inspectVLANs(read.body, groups);
    } catch (error) {
      return 'unknown';
    }
  }

  /**
   * @param {PortGroup[]} groups Groups saved in the Switch checkpoint.
   * @param {Function} authorize Check availability and dispatch the supplied PATCH immediately,
   *   or return a cancellation or failure without sending it.
   * @returns {Promise<SwitchResult>} Retry only after every previous VLAN is confirmed.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Patch/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Get/
   */
  async function setVLANs(groups, authorize) {
    if (!groups.length || groups.some(group => !group.ports || !group.ports.length)) {
      return { ok: false, reason: 'Unsupported switch or port group' };
    }
    const params = switchRequest();
    const payload = JSON.stringify(buildVlanPayload(groups));
    for (let attempt = 1; ; attempt++) {
      const patch = await authorize(attempt, () => httpRequest('Patch', () => xapi.Command.HttpClient.Patch(params, payload)));
      if (patch.cancelled || patch.reason) return patch;
      const uncertain = [0, 408, 429, 502, 503, 504].includes(patch.status);
      if (!uncertain && (!patch.ok || patch.status !== 204)) {
        return { ok: false, reason: 'Switch PATCH failed (HTTP ' + patch.status + ')' };
      }

      // A timeout may follow a successful write. Read before deciding whether to retry.
      if (uncertain) await retryDelay(attempt);
      const read = await httpRequest('Get', () => xapi.Command.HttpClient.Get(params));
      if (!read.ok || read.status !== 200) return { ok: false, reason: 'Switch readback failed' };
      let observed;
      try {
        observed = inspectVLANs(read.body, groups);
      } catch (error) {
        return { ok: false, reason: 'Invalid switch readback' };
      }
      if (observed === 'target') return { ok: true };
      if (observed !== 'previous') return { ok: false, reason: 'Inconsistent switch VLANs' };
      if (attempt >= attempts) return { ok: false, reason: 'Switch VLANs unchanged' };
      if (!uncertain) await retryDelay(attempt);
    }
  }

  /**
   * Report the switch to Control Hub once. Core schedules the next observation.
   * @returns {Promise<void>} Log a generic warning on inventory or registration failure.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Get/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Peripherals.Connect/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Peripherals.HeartBeat/
   */
  async function registerLinkLocal() {
    try {
      const response = await xapi.Command.HttpClient.Get({
        Url: 'https://169.254.1.254/restconf/data/Cisco-IOS-XE-device-hardware-oper:device-hardware-data',
        Timeout: 5, AllowInsecureHTTPS: true, ResultBody: 'PlainText',
        Header: ['Accept: application/yang-data+json',
          'Authorization: Basic ' + btoa(config.SWITCH_USERNAME + ':' + config.SWITCH_PASSWORD)]
      });
      if (Number(response.StatusCode) !== 200 || (response.status && response.status !== 'OK')) throw new Error('Switch unavailable');
      const hardware = JSON.parse(response.Body)['Cisco-IOS-XE-device-hardware-oper:device-hardware-data']['device-hardware'];
      const inventory = hardware['device-inventory'][0];
      const model = inventory['part-number'];
      const id = inventory['serial-number'];
      const software = hardware['device-system-data']['software-version'].match(/Version\s+(\d+\.\d+\.\d+)/);
      if (!model || !id || !software) throw new Error('Switch inventory unavailable');
      await checkedResponse(xapi.Command.Peripherals.Connect({
        HardwareInfo: model, ID: id, Name: model, SoftwareInfo: software[1],
        NetworkAddress: '169.254.1.254', SerialNumber: id, Type: 'ControlSystem'
      }));
      await checkedResponse(xapi.Command.Peripherals.HeartBeat({ ID: id, Timeout: 330 }));
    } catch (error) {
      console.warn('DWS: Could not report the link-local switch.');
    }
  }

  return { supportsTopology, vlanGroups, observedVLANs, setVLANs, registerLinkLocal };
}
