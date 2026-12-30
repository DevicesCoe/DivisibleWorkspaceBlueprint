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
 * Primary record storage for the Divisible Workspace Blueprint.
 * Core owns live settings. Workspace owns checkpoints and recovery decisions.
 * @module DWS_Storage
 */

/**
 * @typedef {object} Checkpoint
 * @property {number} version Record format.
 * @property {'Switch'|'Nodes'|'Primary'} step Next phase to reconcile.
 * @property {string} id Transition identifier.
 * @property {string} previous Last completed membership.
 * @property {string} target Requested membership.
 * @property {string[]} tokens Ordered Node challenges.
 * @property {object} scope Installation and peripheral identities for comparison on restart.
 * @property {number} [started] Primary migration start in milliseconds since epoch.
 * @property {boolean} [finalizing] Target staged before Room Controls reveal.
 */

/**
 * @param {object} dependencies Primary runtime dependencies.
 * @param {object} dependencies.xapi RoomOS xAPI.
 * @param {object} dependencies.config Live installation settings, read at serialization time.
 * @param {function(string):number[]} dependencies.participatingNodes Resolve membership for this topology.
 * @returns {object} Source generators and operations for the two inactive records.
 */
export function createStorage({ xapi, config, participatingNodes }) {
  /**
   * Check phase, timing and ordered receipts against the saved membership.
   * Workspace compares the scope with live configuration before resuming.
   * @param {string} state Saved workspace state.
   * @param {Checkpoint} pending Candidate recovery record.
   * @returns {{action:string,nodes:number[],tickets:object[]}|undefined} Parsed membership or no evidence.
   */
  function parseCheckpoint(state, pending) {
    if (!pending || pending.version !== 1 || !['Switch', 'Nodes', 'Primary'].includes(pending.step)) return;
    const { id, previous, target, tokens, started, step } = pending;
    if (typeof id !== 'string' || !/^\d{1,16}_\d{1,10}_\d{1,10}$/.test(id)) return;
    if (pending.finalizing !== undefined) {
      if (pending.finalizing !== true || step !== 'Primary' || target !== state) return;
    } else if (previous !== state) return;
    if ((previous === 'Split') === (target === 'Split')) return;
    const action = previous === 'Split' ? 'Combine' : 'Split';
    const nodes = participatingNodes(action === 'Split' ? previous : target);
    if (!nodes.length || !Array.isArray(tokens) || tokens.length !== nodes.length) return;
    if (step === 'Primary') {
      if (!Number.isSafeInteger(started) || started < 0) return;
    } else if (started !== undefined) return;
    if (!pending.scope || typeof pending.scope !== 'object') return;
    const tickets = [];
    for (const node of nodes) {
      const key = action + ':' + id + '_' + node;
      const token = tokens[tickets.length];
      if (typeof token !== 'string' || !token.startsWith(key + ':') || !/^\d{1,16}_\d{1,10}$/.test(token.slice(key.length + 1))) return;
      tickets.push({ node, key, token, result: 'Unconfirmed' });
    }
    return { action, nodes, tickets };
  }

  /**
   * Preserve web installer fields alongside the reviewed settings.
   * @param {object} draft Advanced settings ready to save.
   * @returns {string} Object entries for the generated configuration.
   */
  function installationFields(draft) {
    const values = { ...config, ...draft };
    const separate = ['TRACKING_DEBUG', 'COMBINED_BANNER', 'SWITCH_USERNAME', 'SWITCH_PASSWORD',
      'REINFORCEMENT', 'REINFORCEMENT_GAIN', '__proto__'];
    return Object.keys(values).filter(key => !separate.includes(key)).map(key =>
      '  ' + JSON.stringify(key) + ': ' + JSON.stringify(values[key])).join(',\n');
  }

  /**
   * @param {object} draft Reviewed Advanced Room Settings, including gain in dB and delay in ms.
   * @returns {string} Complete inactive DWS_Config source, preserving installer fields.
   */
  function configurationSource(draft) {
    const reinforcement = draft.REINFORCEMENT;
    const reinforcementGain = draft.REINFORCEMENT_GAIN;
    return `/*========================================================================//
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

//=========================================================================//
//                        **** ADMIN SETTINGS ****                         //
//=========================================================================*/

// ENABLE OR DISABLE ADDITIONAL "DEBUG" LEVEL CONSOLE OUTPUT
// TRACKING DEBUG PROVIDES MICROPHONE ACTIVITY "DEBUG" DURING COMBINED CALLS
// ACCEPTED VALUES: true, false
const TRACKING_DEBUG = ${JSON.stringify(config.TRACKING_DEBUG)};

// ONLY CHANGE IF YOU ARE NOT USING THE DEFAULT U:P IN USB CONFIGURATION FILE
const SWITCH_USERNAME = ${JSON.stringify(config.SWITCH_USERNAME, null, 2)};
const SWITCH_PASSWORD = ${JSON.stringify(config.SWITCH_PASSWORD, null, 2)};

// ENABLE OR DISABLE THE COMBINED ROOM BANNER ON DISPLAYS
// ACCEPTED VALUES: true, false
const COMBINED_BANNER = ${JSON.stringify(config.COMBINED_BANNER)};

// ENABLE OR DISABLE PRESENTER REINFORCEMENT OF USB OR ANALOG INPUTS
// ACCEPTED VALUES: 'On', 'Off'
const REINFORCEMENT = ${JSON.stringify(reinforcement, null, 2)};

// PRESENTER REINFORCEMENT INPUT GAIN (-54 TO 0 dB)
const REINFORCEMENT_GAIN = ${reinforcementGain};

//=========================================================================//
//                     **** DO NOT EDIT BELOW HERE ****                    //
//=========================================================================*/

export default {
${installationFields(draft)},
  COMBINED_BANNER,
  TRACKING_DEBUG,
  SWITCH_USERNAME,
  SWITCH_PASSWORD,
  REINFORCEMENT,
  REINFORCEMENT_GAIN
};`;
  }

  /**
   * @param {'DWS_Config'|'DWS_State'} Name Primary record to replace.
   * @param {string} source Complete generated module body.
   * @returns {Promise<boolean>} True only for one matching inactive source after acknowledgement.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Macros.Macro.Get/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Macros.Macro.Save/
   */
  async function saveGeneratedMacro(Name, source) {
    try {
      const result = await xapi.Command.Macros.Macro.Save({ Name, Overwrite: 'True' }, source);
      if (!result || result.status !== 'OK') return false;
      // A lost or mismatched readback cannot authorize the next transition step.
      const response = await xapi.Command.Macros.Macro.Get({ Name, Content: 'True' });
      if (!response || (response.status !== undefined && response.status !== 'OK')) return false;
      const records = Array.isArray(response.Macro) ? response.Macro : [response.Macro];
      const record = records[0];
      return records.length === 1 && !!record && record.Name === Name &&
        (record.Active === false || record.Active === 'False') && record.Content === source;
    } catch (error) {
      return false;
    }
  }

  /**
   * @param {object} draft Reviewed settings to persist before applying them.
   * @returns {Promise<boolean>} Whether the configuration was saved.
   */
  async function saveConfiguration(draft) {
    const gain = draft.REINFORCEMENT_GAIN;
    const delay = draft.PRIMARY_DELAY;
    const levels = [draft.MICS_HIGH_PRI, draft.MICS_HIGH_NODE1, draft.MICS_HIGH_NODE2];
    if (!['On', 'Off'].includes(draft.REINFORCEMENT) || !['On', 'Off'].includes(draft.AUTOMODE_DEFAULT) ||
        !Number.isInteger(gain) || gain < -54 || gain > 0 || !Number.isInteger(delay) || delay < 0 || delay > 290 ||
        !levels.every(level => Number.isInteger(level) && level > 20 && level <= 100)) return false;
    return saveGeneratedMacro('DWS_Config', configurationSource(draft));
  }

  /**
   * @param {string} state Workspace to load on restart.
   * @param {Checkpoint} [pending] Unfinished operation, including a staged target.
   * @param {Checkpoint} [completed] Last verified Primary operation after reveal.
   * @returns {string} Inactive DWS_State source.
   */
  function stateSource(state, pending, completed) {
    return `/*========================================================================//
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

const STATE = '${state}';
const PENDING = ${JSON.stringify(pending)};

export default {
  STATE,
  PENDING${completed ? ',\n  LAST_PRIMARY: ' + JSON.stringify(completed) : ''}
};`;
  }

  /**
   * @param {string} state Workspace selected by the transition owner.
   * @param {Checkpoint} [pending] Preserve until reveal succeeds.
   * @param {Checkpoint} [completed] Retain the receipts after completion.
   * @returns {Promise<{ok:boolean}>} Whether the saved checkpoint was verified.
   */
  async function setPrimaryState(state, pending, completed) {
    if (state !== 'Split' && !participatingNodes(state).length) return { ok: false };
    if (completed !== undefined && (pending !== undefined || !completed || completed.finalizing !== true)) return { ok: false };
    const record = pending === undefined ? completed : pending;
    if (record !== undefined && !parseCheckpoint(state, record)) return { ok: false };
    return { ok: await saveGeneratedMacro('DWS_State', stateSource(state, pending, completed)) };
  }

  return { parseCheckpoint, configurationSource, stateSource, saveConfiguration, setPrimaryState };
}
