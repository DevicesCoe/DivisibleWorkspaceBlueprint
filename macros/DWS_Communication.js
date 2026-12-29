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
 * Primary to Node communication helpers. Workspace owns transition retries.
 * @module DWS_Communication
 */

const NODE_STATUS_WIDGET = 'dws_transition_status';

/**
 * Parse selected fields from one XML document without constructing an XML tree.
 * @param {string} xml RoomOS getxml response.
 * @param {Record<string, string[]>} paths Record paths mapped to scalar child paths and optional @item.
 * @returns {Record<string, Array<Record<string, string>>>|undefined} Unique requested sections, or undefined for malformed or ambiguous XML.
 */
export function readXMLRecords(xml, paths) {
  if (typeof xml !== 'string') return;
  const source = xml.trim().replace(/^<\?xml\s+[^?]*\?>\s*/, '');
  const token = /<([/]?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/g;
  const records = Object.create(null);
  const sections = new Set();
  const seen = new Set();
  const nested = Object.create(null);
  for (const path of Object.keys(paths)) {
    for (const field of paths[path]) {
      if (field.includes('/')) nested[path + '/' + field.split('/')[0]] = path;
    }
    records[path] = [];
    const parts = path.split('/');
    while (parts.length > 1) {
      parts.pop();
      sections.add(parts.join('/'));
    }
  }
  // Check every tag, but build paths only down branches that can contain requested records.
  const stack = [];
  const selectedPaths = [];
  let offset = 0, match, field;
  while ((match = token.exec(source))) {
    if (match.index !== offset) return;
    offset = token.lastIndex;
    const parent = selectedPaths[stack.length - 1];
    if (match[5] !== undefined) {
      if (!stack.length) return;
      if (field) field.record[field.name] = match[5].trim();
      else if (parent && match[5].trim()) return;
      continue;
    }
    const name = match[2];
    if (match[1]) {
      if (match[3] || match[4] || stack.pop() !== name) return;
      if (parent) selectedPaths.pop();
      field = undefined;
      continue;
    }
    if (field || (!stack.length && (match.index || !sections.has(name)))) return;
    const unrelated = stack.length > selectedPaths.length;
    if (!match[4]) stack.push(name);
    if (unrelated) continue;
    const path = parent ? parent + '/' + name : name;
    const section = sections.has(path);
    if (section) {
      if (seen.has(path)) return;
      seen.add(path);
    }
    if (records[path]) {
      const record = {};
      if (paths[path].includes('@item')) {
        const items = match[3].match(/\sitem\s*=\s*["']\d+["']/g);
        if (!items || items.length !== 1) return;
        record.id = items[0].match(/\d+/)[0];
      }
      records[path].push(record);
    } else {
      const root = nested[parent] || parent;
      if (records[root]) {
        const key = path.slice(root.length + 1);
        const record = records[root][records[root].length - 1];
        if (paths[root].includes(key) || nested[path]) {
          if (record[key] !== undefined) return;
          record[key] = '';
          if (!match[4] && !nested[path]) field = { record, name: key };
        }
      }
    }
    if (!match[4] && (section || records[path] || nested[path])) selectedPaths.push(path);
  }
  if (offset === source.length && !stack.length && seen.size) return records;
}

/**
 * Create the Primary-owned transport facade. It validates configured Node hosts,
 * authenticates and bounds requests, and classifies DWS4 receipts. Callers decide retries.
 * @param {object} dependencies
 * @param {object} dependencies.xapi RoomOS xAPI object.
 * @param {object} dependencies.config Generated Primary configuration.
 * @param {Function} dependencies.httpRequest Normalized HttpClient request wrapper.
 * @returns {object} Communication operations for Node status, inventory and messages.
 */
export function createCommunication({ xapi, config, httpRequest }) {
  /** @param {string} host Configured Node host. @returns {boolean} Whether the host is a supported literal configured Node address. */
  function validNodeHost(host) {
    if (typeof host !== 'string' || host.length > 253 || host !== host.trim()) return false;
    if (host !== config.NODE1_HOST && !(config.NWAY === 'Three Way' && host === config.NODE2_HOST)) return false;
    if (/^\[[0-9a-f:]+\]$/i.test(host)) {
      const parts = host.slice(1, -1).split('::');
      const words = parts.filter(Boolean).join(':').split(':');
      return words.every(word => /^[0-9a-f]{1,4}$/i.test(word)) &&
        (parts.length === 1 ? words.length === 8 : parts.length === 2 && words.length < 8);
    }
    const labels = host.split('.');
    if (/^[0-9.]+$/.test(host)) {
      return labels.length === 4 && labels.every(label => /^(0|[1-9]\d{0,2})$/.test(label) && Number(label) <= 255);
    }
    return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  }

  /**
   * Read a single status or configuration location from a configured Node.
   * @param {number} node Node number.
   * @param {string} location RoomOS getxml location.
   * @param {number} [timeout] Maximum request time in seconds.
   * @returns {Promise<string|undefined>} Authenticated XML, or undefined when unavailable.
   */
  async function readNodeXML(node, location, timeout = 3) {
    const host = node === 1 ? config.NODE1_HOST : config.NODE2_HOST;
    if (!validNodeHost(host)) return;
    const params = {
      Timeout: timeout, AllowInsecureHTTPS: 'True', ResultBody: 'PlainText',
      Url: 'https://' + host + '/getxml?location=' + location,
      Header: ['Authorization: Basic ' + config.MACRO_LOGIN]
    };
    const response = await httpRequest('Get', () => xapi.Command.HttpClient.Get(params));
    if (response.ok && response.status === 200 && typeof response.body === 'string') return response.body;
  }

  /**
   * @param {number} node Participating Node number.
   * @returns {Promise<string|undefined>} A single observed standby state, if available.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Standby.State/
   */
  async function nodeStandby(node) {
    const path = 'Status/Standby';
    const records = readXMLRecords(await readNodeXML(node, path), { [path]: ['State'] });
    if (records && records[path].length === 1) return records[path][0].State;
  }

  /** @param {number} node Node number. @returns {Promise<{receipt?:string,session?:string,navigator?:string}>} Current hidden DWS4 receipt and session. */
  async function readNodeStatus(node) {
    const xml = await readNodeXML(node, 'Status/UserInterface/Extensions/Widget');
    const path = 'Status/UserInterface/Extensions/Widget';
    const records = readXMLRecords(xml, { [path]: ['WidgetId', 'Value'] });
    if (!records) return {};
    function uniqueValue(id) {
      const matches = records[path].filter(widget => widget.WidgetId === id);
      if (matches.length === 1) return matches[0].Value;
    }
    const status = { receipt: uniqueValue(NODE_STATUS_WIDGET), session: uniqueValue('dws_control_session') };
    const navigator = uniqueValue('dws_nav_status');
    if (navigator) status.navigator = navigator;
    return status;
  }

  /** @param {object} ticket Node transition ticket. @param {string} value Current receipt. @returns {string|undefined} Explicit matching result. */
  function nodeReceipt(ticket, value) {
    if (value === 'DWS4:Applied:' + ticket.token) return 'Applied';
    if (value === 'DWS4:Busy:' + ticket.token) return 'Busy';
    if (value === 'DWS4:Failed:' + ticket.token) return 'Failed';
  }

  /** @param {object} ticket Node transition ticket. @param {boolean} preparing Whether a fresh Ready receipt is required. @param {number} attempts Maximum status observations. */
  async function waitForNode(ticket, preparing, attempts) {
    const prefix = 'DWS4:Ready:' + ticket.key + ':';
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) {
        // Check Ready sooner while retaining the 2250 ms window across its three retries.
        const delay = preparing ? 250 + (attempt - 1) * 500 : 750;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      const { receipt: value, session } = await readNodeStatus(ticket.node);
      if (!value) continue;
      if (preparing) {
        if (value.startsWith(prefix) && /^\d{1,16}_\d{1,10}$/.test(value.slice(prefix.length))) {
          if (ticket.key.startsWith('Combine:') && session !== value.slice(prefix.length)) continue;
          ticket.token = value.slice('DWS4:Ready:'.length);
          return 'Ready';
        }
      } else {
        const result = nodeReceipt(ticket, value);
        if (result) return result;
      }
    }
    return 'Unconfirmed';
  }

  /**
   * Read only the two activity branches, in parallel, at every checkpoint.
   * @param {number} node Node number.
   * @returns {Promise<'idle'|'busy'|'unknown'>} Current call and sharing state.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.SystemUnit.State.NumberOfActiveCalls/
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Conference.Presentation.Mode/
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Conference.Presentation.LocalInstance[n].SendingMode/
   */
  async function nodeActivity(node) {
    const [calls, sharing] = await Promise.all([
      readNodeXML(node, 'Status/SystemUnit/State/NumberOfActiveCalls', 5),
      readNodeXML(node, 'Status/Conference/Presentation', 5)
    ]);
    const activity = parseActivity(calls, sharing);
    if (activity === 'unknown') console.error('DWS: Call or presentation status unavailable for Node ' + node);
    return activity;
  }

  /** @param {string} calls Node call XML. @param {string} sharing Node presentation XML. @returns {'idle'|'busy'|'unknown'} Parsed call and sharing state. */
  function parseActivity(calls, sharing) {
    const state = 'Status/SystemUnit/State';
    const presentation = 'Status/Conference/Presentation';
    const instance = presentation + '/LocalInstance';
    const counts = readXMLRecords(calls, { [state]: ['NumberOfActiveCalls'] });
    const records = readXMLRecords(sharing, {
      [presentation]: ['Mode'], [instance]: ['SendingMode']
    });
    if (!counts || counts[state].length !== 1 || !records || records[presentation].length !== 1) return 'unknown';
    const callCount = counts[state][0].NumberOfActiveCalls;
    const mode = records[presentation][0].Mode;
    const local = records[instance];
    if (!/^\d+$/.test(String(callCount)) || typeof mode !== 'string' || !mode.trim() ||
        local.some(item => typeof item.SendingMode !== 'string' || !item.SendingMode.trim())) return 'unknown';
    return Number(callCount) || mode !== 'Off' || local.some(item => item.SendingMode !== 'Off') ? 'busy' : 'idle';
  }

  /** @param {number} node Node number. @param {string} message DWS4 command text supplied by Core or Workspace. @returns {Promise<{ok:boolean,node:number,status?:number,reason?:string}>} Transport receipt result. */
  async function sendMessage(node, message) {
    const host = node === 1 ? config.NODE1_HOST : config.NODE2_HOST;
    if (!validNodeHost(host)) return { ok: false, node, reason: 'invalid host' };
    const params = {
      Timeout: 5, AllowInsecureHTTPS: 'True', ResultBody: 'PlainText',
      Url: 'https://' + host + '/putxml',
      Header: ['Authorization: Basic ' + config.MACRO_LOGIN, 'Content-Type: text/xml']
    };
    const payload = '<Command><Message><Send><Text>' + message + '</Text></Send></Message></Command>';
    const response = await httpRequest('Post', () => xapi.Command.HttpClient.Post(params, payload));
    const body = typeof response.body === 'string' ? response.body : '';
    if (response.ok && response.status === 200 && /<(?:Message)?SendResult\b[^>]*\sstatus=["']OK["'][^>]*>/i.test(body) &&
        !/<Error\b|\sstatus=["'](?!OK["'])/i.test(body)) return { ok: true, node };
    return { ok: false, node, status: response.status, reason: response.status ? 'HTTP ' + response.status + ', command unconfirmed' : 'no response' };
  }

  return { validNodeHost, readNodeXML, readNodeStatus, nodeStandby, nodeReceipt, waitForNode, nodeActivity, parseActivity, sendMessage };
}
