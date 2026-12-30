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
 * Primary audio routing for the Divisible Workspace Blueprint.
 * createAudioRouting owns connector assignments, delay, monitoring and recovery.
 * Queue each operation once. Helpers inside a queued action never await the queue.
 * Core owns call generations and settings persistence. SAM owns its meter listeners.
 * @module DWS_AudioRouting
 */

import { SAM } from './DWS_Audio';
import { usableInventory } from './DWS_Peripherals';

/**
 * @typedef {object} MonitoringRecovery
 * @property {number} generation Call owning the inventory subscription.
 * @property {Function} unsubscribe Remove the peripheral listener.
 * @property {number} [timer] Pending three-second retry.
 * @property {boolean} [presenterPending] Keep audience meters while waiting for the presenter.
 */

/**
 * @param {object} options Primary dependencies.
 * @param {object} options.xapi RoomOS interface.
 * @param {object} options.config Live Primary settings.
 * @param {Function} options.checkedResponse Reject explicit command errors.
 * @param {Function} options.verifyReadback Retry observations only.
 * @param {Function} options.participatingNodes Resolve workspace membership.
 * @param {function(): string} options.readWorkspace Completed workspace.
 * @param {function(): number} options.readGeneration Current call generation.
 * @param {function(): boolean} options.isCallActive Call setup or operation in progress.
 * @param {function(number): boolean} options.currentCall Core authorization for this generation.
 * @param {Function} options.showMicrophone Publish verified routing.
 * @param {Function} options.microphonePairReady Check panel availability.
 * @param {Function} options.onActivity Forward SAM events and their freshness predicate.
 * @param {number} options.minGain Minimum reinforcement gain in dB.
 * @param {number} options.maxGain Maximum reinforcement gain in dB.
 * @returns {object} Queued audio operations, observations and settings helpers.
 */
export function createAudioRouting({ xapi, config: DWS, checkedResponse, verifyReadback,
  participatingNodes, readWorkspace, readGeneration, isCallActive, currentCall,
  showMicrophone, microphonePairReady, onActivity, minGain: MIN_REINFORCEMENT_GAIN,
  maxGain: MAX_REINFORCEMENT_GAIN }) {
  // Serialize presenter changes with startup, Advanced Settings saves and microphone restoration.
  const REINFORCEMENT_ID = 416;
  const REINFORCEMENT_NAME = 'DWS Reinforcement';
  /** @type {boolean|undefined} Last verified presenter routing, unknown on incomplete reads. */
  let presenterEnabled = true;
  /** @type {boolean|undefined} Last verified audience routing. */
  let audienceEnabled = true;
  /** @type {Promise<*>} Settled queue tail survives individual failures. */
  let audioPending = Promise.resolve();

  // Keep invalid gain values out of the audio route. Zero is a valid saved gain.
  /** @returns {number} Gain in dB, defaulting to -26 for invalid values. */
  function configuredReinforcementGain() {
    const gain = DWS.REINFORCEMENT_GAIN;
    return Number.isInteger(gain) && gain >= MIN_REINFORCEMENT_GAIN && gain <= MAX_REINFORCEMENT_GAIN ? gain : -26;
  }

  /**
   * @param {Function} operation
   * @returns {Promise<*>} Operation result or rejection after earlier work settles.
   */
  function queueAudio(operation) {
    const result = audioPending.then(operation);
    audioPending = result.catch(() => {});
    return result;
  }

  /**
   * @param {string} message
   * @param {number} [duration]
   * @returns {Promise<void>} Report failure for the supplied seconds, zero until dismissed.
   * @roomosxapi [Command.UserInterface.Message.Alert.Display](https://roomos.cisco.com/xapi/Command.UserInterface.Message.Alert.Display/)
   */
  async function audioFailure(message, duration = 15) {
    console.error('DWS: ' + message);
    try {
      await xapi.Command.UserInterface.Message.Alert.Display({
        Duration: duration, Title: 'Audio Configuration Incomplete', Text: message
      });
    } catch (error) {
      console.error('DWS: Could not display audio configuration alert.');
    }
  }

  /**
   * @returns {Promise<object[]>} Unique local inputs including group 1.
   * @throws {Error} Missing or ambiguous inventory.
   * @roomosxapi [Status.Audio.Input.LocalInput](https://roomos.cisco.com/xapi/Status.Audio.Input.LocalInput/)
   */
  async function readInputs() {
    const inputs = await xapi.Status.Audio.Input.LocalInput.get();
    if (!Array.isArray(inputs) || !inputs.some(input => Number(input.id) === 1) ||
        inputs.some(input => !Number.isInteger(Number(input.id)) || Number(input.id) < 1) ||
        new Set(inputs.map(input => Number(input.id))).size !== inputs.length) {
      throw new Error('Local input inventory unavailable');
    }
    return inputs;
  }

  /**
   * @param {object} group
   * @returns {string[]} Canonical connector identifiers.
   * @throws {Error} Duplicate or malformed connector.
   */
  function connectors(group) {
    if (group.Connector === undefined) return [];
    const seen = new Set();
    return [].concat(group.Connector).map(item => {
      const value = typeof item === 'string' ? item : item && item.Value;
      // Only canonical RoomOS connector identifiers can prove presence or absence.
      if (typeof value !== 'string' || value !== value.trim() || seen.has(value) ||
          !/^(ARC|AirPlay|Ethernet|HDMI|InternalSpeaker|Line|Microphone|USBC|USBInterface|WebView)\.[1-9]\d*$/.test(value)) {
        throw new Error('Invalid connector record');
      }
      seen.add(value);
      return value;
    });
  }

  /**
   * @param {object[]} inputs
   * @param {string} connector
   * @returns {number|undefined} Owning group or no assignment.
   * @throws {Error} Ambiguous or foreign group 416.
   */
  function connectorOwner(inputs, connector) {
    const matches = inputs.filter(input => connectors(input).includes(connector));
    if (matches.length > 1) throw new Error('Ambiguous connector ownership');
    const owner = matches[0];
    if (owner && Number(owner.id) === REINFORCEMENT_ID && owner.Name !== REINFORCEMENT_NAME) {
      throw new Error('Input 416 belongs to another application');
    }
    return owner && Number(owner.id);
  }

  /**
   * @param {number} [generation]
   * @returns {void} Allow workspace work or an authorized call.
   * @throws {Error} Call authorization expired.
   */
  function requireCurrentCall(generation) {
    if (generation !== undefined && !currentCall(generation)) throw new Error('Call ended');
  }

  // A connector can belong to only one input. Recover a detached microphone after a failed move.
  /**
   * @param {object[]} inputs
   * @param {string} connector
   * @param {number|undefined} target
   * @param {number} [generation]
   * @returns {Promise<void>} Move or detach and verify before continuing.
   * @throws {Error} Foreign ownership, expired call or unconfirmed move.
   * @roomosxapi [Command.Audio.LocalInput.RemoveConnector](https://roomos.cisco.com/xapi/Command.Audio.LocalInput.RemoveConnector/)
   * @roomosxapi [Command.Audio.LocalInput.AddConnector](https://roomos.cisco.com/xapi/Command.Audio.LocalInput.AddConnector/)
   */
  async function moveConnector(inputs, connector, target, generation) {
    const source = connectorOwner(inputs, connector);
    if (source === target) return;
    if (source !== undefined && source !== 1 && source !== REINFORCEMENT_ID) {
      throw new Error('Presenter connector belongs to another audio group');
    }
    const [type, id] = connector.split('.');
    const params = { ConnectorType: type, ConnectorId: Number(id) };
    const input = xapi.Command.Audio.LocalInput;
    requireCurrentCall(generation);
    try {
      if (source) await checkedResponse(input.RemoveConnector({ ...params, InputId: source }));
      requireCurrentCall(generation);
      if (target) await checkedResponse(input.AddConnector({ ...params, InputId: target }));
      if (connectorOwner(await readInputs(), connector) !== target) throw new Error('Connector move unconfirmed');
    } catch (error) {
      // A rejected command may have applied. Never add a second copy or undo a successful mute.
      const current = connectorOwner(await readInputs(), connector);
      if (current === target) return;
      if (!current && source && target) {
        requireCurrentCall(generation);
        try { await checkedResponse(input.AddConnector({ ...params, InputId: source })); }
        catch (rollback) { console.warn('DWS: Verifying restored connector.'); }
        if (connectorOwner(await readInputs(), connector) !== source) throw new Error('Connector rollback unconfirmed');
      }
      throw error;
    }
  }

  /** @returns {string|undefined} Local USB or analog type, absent for Ethernet or no presenter. */
  function presenterType() {
    if (DWS.PRESENTER_MIC === 'USB') return 'USBInterface';
    if (DWS.PRESENTER_MIC === 'Analog') return 'Microphone';
  }

  /** @returns {'Off'|'On'} RoomOS mute is the inverse of Presenter Reinforcement. */
  function reinforcementMute() {
    return DWS.REINFORCEMENT === 'On' ? 'Off' : 'On';
  }

  /**
   * @param {object[]} outputs
   * @param {number} id
   * @param {number} inputId
   * @returns {object[]|undefined} Matching links only for a single healthy output.
   */
  function outputLinks(outputs, id, inputId) {
    const matches = outputs.filter(output => Number(output.id) === id);
    if (matches.length !== 1 || (matches[0].status && matches[0].status !== 'OK')) return;
    return [].concat(matches[0].Input || []).filter(item => Number(item.id) === inputId);
  }

  /** @returns {boolean} Exactly one link at the configured gain, or no link when disconnected. */
  function linkVerified(outputs, id, inputId, gain) {
    const links = outputLinks(outputs, id, inputId);
    if (!links) return false;
    if (gain === undefined) return links.length === 0;
    return links.length === 1 && String(links[0].Gain) === String(gain);
  }

  /**
   * @param {object[]} inputs
   * @param {object[]} outputs
   * @param {boolean} enabled
   * @param {boolean} checkConnector
   * @param {boolean} [combined] Omit while HDMI is being prepared separately.
   * @returns {boolean} Whether the owned links, gain and requested connector agree.
   * @throws {Error} Ambiguous input ownership.
   */
  function reinforcementVerified(inputs, outputs, enabled, checkConnector, combined) {
    const group = inputs.find(item => Number(item.id) === REINFORCEMENT_ID);
    const type = presenterType();
    const selected = type && type + '.1';
    const target = reinforcementMute() === 'Off' ? REINFORCEMENT_ID : 1;
    if (checkConnector && selected && connectorOwner(inputs, selected) !== (enabled ? target : undefined)) return false;
    if (!group || group.Name !== REINFORCEMENT_NAME || group.Direct !== 'On' ||
        group.Mute !== reinforcementMute()) return false;
    if (connectors(group).some(value => value !== selected)) return false;
    const gain = type ? configuredReinforcementGain() : undefined;
    return linkVerified(outputs, 2, REINFORCEMENT_ID, gain) &&
      (combined === undefined || linkVerified(outputs, 905, REINFORCEMENT_ID, combined ? gain : undefined));
  }

  /**
   * @param {boolean} enabled
   * @param {boolean} checkConnector
   * @param {boolean} [combined] Also check the HDMI link when specified.
   * @returns {Promise<void>} Confirm speaker routing before moving the microphone or completing setup.
   * @throws {Error} Readback exhausted.
   * @roomosxapi [Status.Audio.Output.LocalOutput](https://roomos.cisco.com/xapi/Status.Audio.Output.LocalOutput/)
   */
  async function verifyReinforcement(enabled, checkConnector, combined) {
    await verifyReadback(async () => {
      const inputs = await readInputs();
      const outputs = await xapi.Status.Audio.Output.LocalOutput.get();
      return reinforcementVerified(inputs, outputs, enabled, checkConnector, combined);
    }, 'Presenter reinforcement unconfirmed');
  }

  /**
   * @param {object[]} outputs
   * @param {number} id
   * @param {number} inputId
   * @param {number} [gain] Target gain in dB, or undefined to disconnect.
   * @returns {Promise<void>} Change only the requested input to output link.
   * @throws {Error} Ambiguous link or failed command.
   * @roomosxapi [Command.Audio.LocalOutput.ConnectInput](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.ConnectInput/)
   * @roomosxapi [Command.Audio.LocalOutput.DisconnectInput](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.DisconnectInput/)
   * @roomosxapi [Command.Audio.LocalOutput.UpdateInputGain](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.UpdateInputGain/)
   */
  async function reconcileLink(outputs, id, inputId, gain) {
    const links = outputLinks(outputs, id, inputId);
    if (!links || links.length > 1) throw new Error('Unconfirmed audio link ' + inputId + ' to ' + id);
    const output = xapi.Command.Audio.LocalOutput;
    const link = { InputId: inputId, OutputId: id };
    if (gain === undefined) {
      if (links.length) await checkedResponse(output.DisconnectInput(link));
    } else if (!links.length) {
      await checkedResponse(output.ConnectInput({ ...link, InputGain: gain }));
    } else if (String(links[0].Gain) !== String(gain)) {
      await checkedResponse(output.UpdateInputGain({ ...link, InputGain: gain }));
    }
  }

  /**
   * @param {boolean} enabled
   * @param {number} [generation]
   * @param {boolean} [combined] Also reconcile HDMI for a completed workspace.
   * @returns {Promise<void>} Reconcile the owned group 416 links and presenter input.
   * @throws {Error} Conflicting ownership, failed command or unverified routing.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Audio.Input.LocalInput[n].Mute/
   * @roomosxapi [Command.Audio.LocalInput.Add](https://roomos.cisco.com/xapi/Command.Audio.LocalInput.Add/)
   * @roomosxapi [Command.Audio.LocalInput.Update](https://roomos.cisco.com/xapi/Command.Audio.LocalInput.Update/)
   */
  async function reconcileReinforcement(enabled, generation, combined) {
    const inputs = await readInputs();
    const group = inputs.find(input => Number(input.id) === REINFORCEMENT_ID);
    const type = presenterType();
    const selected = type && type + '.1';
    const settings = { InputId: REINFORCEMENT_ID, Direct: 'On', Mute: reinforcementMute() };
    const needsUpdate = group && (group.Mute !== settings.Mute || group.Direct !== settings.Direct);
    const input = xapi.Command.Audio.LocalInput;

    if (group && (group.Name !== REINFORCEMENT_NAME ||
        connectors(group).some(value => value !== 'USBInterface.1' && value !== 'Microphone.1'))) {
      throw new Error('Input 416 is not dedicated to DWS reinforcement');
    }
    requireCurrentCall(generation);
    if (!group) {
      await checkedResponse(input.Add({ ...settings, Name: REINFORCEMENT_NAME }));
    } else {
      // Mute before changing a live route. Never unmute a previous presenter source.
      if (needsUpdate && settings.Mute === 'On') await checkedResponse(input.Update(settings));
      for (const connector of connectors(group)) {
        if (connector !== selected) await moveConnector(inputs, connector, 1, generation);
      }
    }

    // Restore the call path even if the speaker link cannot be read or repaired.
    if (selected && (!enabled || settings.Mute === 'On')) {
      await moveConnector(inputs, selected, enabled ? 1 : undefined, generation);
    }

    // Keep the USB or analog links and their gain while reinforcement is muted.
    const outputs = await xapi.Status.Audio.Output.LocalOutput.get();
    requireCurrentCall(generation);
    const gain = selected ? configuredReinforcementGain() : undefined;
    await reconcileLink(outputs, 2, REINFORCEMENT_ID, gain);
    if (combined !== undefined) {
      requireCurrentCall(generation);
      await reconcileLink(outputs, 905, REINFORCEMENT_ID, combined ? gain : undefined);
    }
    if (needsUpdate && settings.Mute === 'Off') {
      requireCurrentCall(generation);
      await checkedResponse(input.Update(settings));
    }
    if (selected && enabled && settings.Mute === 'Off' && connectorOwner(inputs, selected) !== REINFORCEMENT_ID) {
      await verifyReinforcement(enabled, false, combined);
      await moveConnector(inputs, selected, REINFORCEMENT_ID, generation);
    }
    await verifyReinforcement(enabled, true, combined);
  }

  /** @returns {Promise<void>} Refresh both groups and report unknown routing. */
  async function observeMicrophones() {
    audienceEnabled = await microphoneState(true).catch(() => undefined);
    presenterEnabled = await microphoneState(false).catch(() => undefined);
    if (audienceEnabled === undefined || (hasPresenter() && presenterEnabled === undefined)) {
      await audioFailure('Microphone routing unknown. Check the audio inputs.');
    }
  }

  /** @returns {boolean} Whether an installed presenter microphone is configured. */
  function hasPresenter() {
    return !!DWS.PRESENTER_MIC && DWS.PRESENTER_MIC !== 'None';
  }

  /**
   * @param {boolean} preserveCallRouting
   * @returns {Promise<boolean>} Whether reinforcement setup succeeded before preparing HDMI.
   */
  async function initializeAudio(preserveCallRouting) {
    let reinforcementReady = false;
    try {
      if (preserveCallRouting) await observeMicrophones();
      else await reconcileReinforcement(presenterEnabled);
      reinforcementReady = true;
    } catch (error) {
      await audioFailure('Could not configure presenter reinforcement. Check the microphone and input group 416.');
    }

    try {
      await routeHDMI(participatingNodes(readWorkspace()).length ? 905 : undefined, reinforcementReady && !preserveCallRouting);
    } catch (error) {
      await audioFailure('Could not configure HDMI audio output group 905.');
    }
    return reinforcementReady;
  }

  /**
   * @param {number} port Candidate HDMI input outside the installed audience camera range.
   * @param {number} presenter Configured Presenter Track connector, even when tracking is off.
   * @returns {Promise<number|undefined>} Unity gain for content, no link for a camera.
   * @throws {Error} Unknown input role.
   * @roomosxapi https://roomos.cisco.com/xapi/Config.Video.Input.Connector.InputSourceType/
   */
  async function hdmiPresentationGain(port, presenter) {
    if (port === presenter) return;
    const role = String(await xapi.Config.Video.Input.Connector[port].InputSourceType.get()).toLowerCase();
    if (['camera', 'document_camera', 'whiteboard_camera'].includes(role)) return;
    if (['pc', 'mediaplayer', 'other'].includes(role)) return 0;
    throw new Error('HDMI source unconfirmed');
  }

  /**
   * Resolve presentation sources by connector, since local input IDs vary by installation.
   * Reserve all installed audience cameras even when only one Node joins.
   * @param {object[]} inputs
   * @param {boolean} combined
   * @returns {Promise<object[]>} One gain per presentation group on output 905.
   * @throws {Error} Unverified camera assignment or incompatible connectors in a group.
   * @roomosxapi https://roomos.cisco.com/xapi/Config.Cameras.PresenterTrack.Connector/
   */
  async function presentationLinks(inputs, combined) {
    const reserved = DWS.NWAY === 'Three Way' ? 3 : 2;
    const lastHDMI = DWS.PLATFORM === 'Room Kit EQ' ? 3 : 5;
    const seen = new Set();
    const routes = [];
    let presenter;
    for (const input of inputs) {
      const inputId = Number(input.id);
      const sources = connectors(input);
      const gains = [];
      for (const source of sources) {
        const [type, number] = source.split('.');
        const port = Number(number);
        if (type === 'HDMI' && port > reserved && port <= lastHDMI) {
          if (combined && presenter === undefined) {
            const value = await xapi.Config.Cameras.PresenterTrack.Connector.get();
            if (!/^(?:[1-9]|1[0-5])$/.test(String(value))) throw new Error('Presenter connector unconfirmed');
            presenter = Number(value);
          }
          gains.push(combined ? await hdmiPresentationGain(port, presenter) : undefined);
        } else if (type === 'AirPlay') {
          gains.push(combined ? 0 : undefined);
        } else if (type === 'USBC' && DWS.PLATFORM !== 'Codec Pro') {
          gains.push(combined ? 8 : undefined);
        } else continue;
        if (seen.has(source)) throw new Error('Ambiguous presentation connector ' + source);
        seen.add(source);
      }
      if (!gains.length) continue;
      // A link carries the entire group. Never route microphone or camera audio along with content.
      if (inputId === 1 || inputId === REINFORCEMENT_ID || gains.length !== sources.length ||
          gains.some(gain => gain !== gains[0]) || (input.status && input.status !== 'OK')) {
        if (!gains.some(gain => gain !== undefined)) continue;
        console.error('DWS: Check presentation audio connectors in local input ' + inputId + '.');
        throw new Error('Incompatible presentation input');
      }
      routes.push({ inputId, gain: gains[0] });
    }
    return routes;
  }

  /** @returns {boolean} Each requested link on output 905 has the expected gain or is absent. */
  function hdmiLinksVerified(outputs, routes) {
    return routes.every(route => linkVerified(outputs, 905, route.inputId, route.gain));
  }

  // An interruption can leave HDMI on either output or detached between commands.
  // Only move the connector if necessary and never take it from an unrelated group.
  /**
   * @param {number} [target]
   * @param {boolean} [manageLink] Preserve live microphone routing on an active-call restart.
   * @returns {Promise<void>} Prepare output 905 and optionally route HDMI 1 to 2 or 905.
   * @throws {Error} Missing inventory, unexpected owner or failed write.
   * @roomosxapi [Command.Audio.LocalOutput.Add](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.Add/)
   * @roomosxapi [Command.Audio.LocalOutput.RemoveConnector](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.RemoveConnector/)
   * @roomosxapi [Command.Audio.LocalOutput.AddConnector](https://roomos.cisco.com/xapi/Command.Audio.LocalOutput.AddConnector/)
   */
  async function routeHDMI(target, manageLink = true) {
    let outputs = await xapi.Status.Audio.Output.LocalOutput.get();
    if (!Array.isArray(outputs) || !outputs.some(group => Number(group.id) === 2)) {
      throw new Error('Local output inventory unavailable');
    }
    const output = xapi.Command.Audio.LocalOutput;
    if (!outputs.some(group => Number(group.id) === 905)) {
      await checkedResponse(output.Add({ AutoconnectRemote: 'On', Loudspeaker: 'Off', Channels: '2', Name: 'DWS Output', OutputId: 905, VolumeControlled: 'Off' }));
      outputs = await xapi.Status.Audio.Output.LocalOutput.get();
    }
    const owners = outputs.filter(group => connectors(group).includes('HDMI.1'));
    const owner = owners.length ? Number(owners[0].id) : undefined;
    if (owners.length > 1 || (owners.length && ![2, 905].includes(owner))) throw new Error('Unexpected HDMI owner');
    // During a transition the completed workspace still describes the previous HDMI route.
    if (!target && !manageLink) return;
    const combined = target === 905;
    const inputs = await readInputs();
    const routes = await presentationLinks(inputs, combined);
    const gain = combined && presenterType() ? configuredReinforcementGain() : undefined;
    if (manageLink) {
      if (!linkVerified(outputs, 905, REINFORCEMENT_ID, gain) && !reinforcementVerified(inputs, outputs, true, true)) {
        throw new Error('Unconfirmed reinforcement input');
      }
      routes.unshift({ inputId: REINFORCEMENT_ID, gain });
    }
    if (!hdmiLinksVerified(outputs, routes)) {
      for (const route of routes) await reconcileLink(outputs, 905, route.inputId, route.gain);
      await verifyReadback(async () => hdmiLinksVerified(await xapi.Status.Audio.Output.LocalOutput.get(), routes),
        'HDMI audio links unconfirmed');
    }
    if (!target || owner === target) return;
    const hdmi = { ConnectorId: 1, ConnectorType: 'HDMI' };
    if (owner) await checkedResponse(output.RemoveConnector({ ...hdmi, OutputId: owner }));
    await checkedResponse(output.AddConnector({ ...hdmi, OutputId: target }));
  }

  /**
   * @param {object[]} devices
   * @param {string} serial
   * @returns {object|undefined} Single connected device or no match.
   * @throws {Error} Duplicate identity.
   */
  function connectedMicrophone(devices, serial) {
    const matches = devices.filter(item => item.Type === 'AudioMicrophone' &&
      item.Status === 'Connected' && item.SerialNumber === serial);
    if (matches.length > 1) throw new Error('Ambiguous microphone identity');
    return matches[0];
  }

  /**
   * @param {object[]} streams
   * @param {object} device
   * @returns {number} Unique installed Ethernet input from 1 through 8.
   * @throws {Error} Missing or ambiguous stream.
   */
  function ethernetInput(streams, device) {
    const matches = streams.filter(stream => stream.StreamName &&
      (stream.StreamName === device.SerialNumber || stream.StreamName === device.ID));
    if (matches.length !== 1 || !/^[1-8]$/.test(String(matches[0].id))) throw new Error('Microphone stream unavailable');
    const id = Number(matches[0].id);
    if (streams.filter(stream => Number(stream.id) === id).length !== 1) throw new Error('Ambiguous microphone input');
    return id;
  }

  /** @type {number|undefined} Installed stream reserved across disconnects. */
  let presenterConnectorId;

  /**
   * @param {boolean} [allowMissing]
   * @returns {Promise<number|undefined>} Installed input or no Ethernet presenter.
   * @throws {Error} Unavailable or ambiguous required device.
   * @roomosxapi [Status.Peripherals.ConnectedDevice](https://roomos.cisco.com/xapi/Status.Peripherals.ConnectedDevice/)
   * @roomosxapi [Status.Audio.Input.Connectors.Ethernet](https://roomos.cisco.com/xapi/Status.Audio.Input.Connectors.Ethernet/)
   */
  async function ethernetPresenter(allowMissing = false) {
    const serial = DWS.PRESENTER_MIC;
    if (!serial || serial === 'None' || presenterType()) return;
    const devices = await xapi.Status.Peripherals.ConnectedDevice.get();
    const device = connectedMicrophone(devices, serial);
    if (!device && allowMissing && usableInventory(devices)) return;
    if (!device) throw new Error('Presenter microphone unavailable');
    if (presenterConnectorId !== undefined) return presenterConnectorId;
    const id = ethernetInput(await xapi.Status.Audio.Input.Connectors.Ethernet.get(), device);
    presenterConnectorId = id;
    return id;
  }

  // The fixed presenter input remains reserved while its microphone is offline.
  // Presenter controls still require a current connection.
  /**
   * @returns {number|Promise<number|undefined>} Cached or newly resolved presenter input.
   * @throws {Error} Unresolved required assignment.
   */
  function reservedPresenterInput() {
    if (presenterConnectorId !== undefined) return presenterConnectorId;
    return ethernetPresenter();
  }

  // Apply only the change needed on the blueprint audience group. Leave the
  // Ethernet presenter and connectors assigned to other input groups alone.
  /**
   * @param {boolean} enabled
   * @param {number} [generation]
   * @returns {Promise<void>} Change audience connectors only, reversing partial changes on failure.
   * @throws {Error} Uncertain ownership, failed move or expired call.
   */
  async function routeAudience(enabled, generation) {
    const presenterId = await reservedPresenterInput();
    const inputs = await readInputs();
    const changed = [];
    try {
      for (let id = 1; id <= 8; id++) {
        if (id === presenterId) continue;
        const owner = connectorOwner(inputs, 'Ethernet.' + id);
        if (enabled ? owner !== undefined : owner !== 1) continue;
        const connector = 'Ethernet.' + id;
        changed.push({ connector, owner });
        await moveConnector(inputs, connector, enabled ? 1 : undefined, generation);
      }
    } catch (error) {
      for (const { connector, owner } of changed.reverse()) {
        requireCurrentCall(generation);
        try {
          const current = await readInputs();
          if (connectorOwner(current, connector) === (enabled ? 1 : undefined)) {
            await moveConnector(current, connector, owner, generation);
          }
        } catch (rollback) {
          console.error('DWS: Check audience microphone routing.');
        }
      }
      throw error;
    }
  }

  // Only a complete readback proves a group is disabled. Partial or foreign
  // ownership cannot be displayed as a successful mute.
  /**
   * @param {boolean} audience
   * @returns {Promise<boolean|undefined>} Verified group availability or unknown.
   * @throws {Error} Unreadable or ambiguous routing.
   */
  async function microphoneState(audience) {
    const type = presenterType();
    const id = audience ? await reservedPresenterInput() : await ethernetPresenter();
    const inputs = await readInputs();
    if (!audience) {
      if (!type && !id) return;
      const owner = connectorOwner(inputs, type ? type + '.1' : 'Ethernet.' + id);
      if (owner === undefined) return false;
      if (owner === 1 || (type && owner === REINFORCEMENT_ID)) return true;
      return;
    }
    const owners = [];
    for (let i = 1; i <= 8; i++) {
      if (i !== id) owners.push(connectorOwner(inputs, 'Ethernet.' + i));
    }
    if (owners.every(owner => owner === 1)) return true;
    if (owners.every(owner => owner === undefined)) return false;
  }

  /**
   * @returns {Promise<boolean>} Whether every installed Primary audience stream remains on group 1.
   * @throws {Error} Missing or ambiguous input evidence.
   */
  async function verifyRemainingAudience() {
    const inputs = await readInputs();
    const devices = await xapi.Status.Peripherals.ConnectedDevice.get();
    if (!usableInventory(devices) || devices.some(item => item.Status === 'Connected' &&
        item.SerialNumber === DWS.PRESENTER_MIC)) return false;
    const streams = await xapi.Status.Audio.Input.Connectors.Ethernet.get();
    const seen = new Set();
    for (const serial of DWS.PRIMARY_MICS) {
      const device = connectedMicrophone(devices, serial);
      if (!device) return false;
      const id = ethernetInput(streams, device);
      if (seen.has(id) || connectorOwner(inputs, 'Ethernet.' + id) !== 1) return false;
      seen.add(id);
    }
    return true;
  }

  /**
   * @param {object} operation
   * @param {boolean} split
   * @param {object[]} outputs
   * @returns {Promise<boolean>} Record a missing stationary presenter only after verifying the remaining Split routes.
   * @throws {Error} Unresolved inventory or routing.
   */
  async function verifyMicrophoneRouting(operation, split, outputs) {
    if (split && hasPresenter() && !presenterType() && !(await ethernetPresenter(true))) {
      if (!(await verifyRemainingAudience())) return false;
      operation.missingPresenter = true;
    } else {
      if (await microphoneState(true) !== true) return false;
      if (hasPresenter() && await microphoneState(false) !== true) return false;
    }
    const inputs = await readInputs();
    return reinforcementVerified(inputs, outputs, true, true, !split) &&
      hdmiLinksVerified(outputs, await presentationLinks(inputs, !split));
  }

  /**
   * @param {boolean} enabled
   * @param {number} [generation]
   * @returns {Promise<void>} Reconcile the selected presenter independently of audience routing.
   * @throws {Error} Unavailable microphone or unverified move.
   */
  async function routePresenter(enabled, generation) {
    const type = presenterType();
    if (type && enabled) return reconcileReinforcement(true, generation, true);
    const id = await ethernetPresenter();
    if (!type && !id) throw new Error('Presenter microphone unavailable');
    // Disabling a microphone must not depend on the loudspeaker route being healthy.
    await moveConnector(await readInputs(), type ? type + '.1' : 'Ethernet.' + id, enabled ? 1 : undefined, generation);
  }

  //=================//
  //  SAM FUNCTIONS  //
  //=================//
  /**
   * @param {string} state
   * @param {boolean} [audience]
   * @param {boolean} [presenter]
   * @returns {object} SAM zones for participating inputs with sampling rates in milliseconds.
   */
  function buildSAMConfig(state, audience = audienceEnabled, presenter = presenterEnabled) {
    const nodes = participatingNodes(state);
    const zones = [];
    if (nodes.length && audience) {
      for (const node of [0, ...nodes]) {
        const prefix = node ? 'NODE' + node : 'PRIMARY';
        const serials = DWS[prefix + '_MICS'];
        if (!serials.length) continue;
        zones.push({
          Label: node ? 'NODE ' + node + ' ROOM' : 'PRIMARY ROOM',
          Independent_Threshold: { High: DWS['MICS_HIGH_' + (node ? prefix : 'PRI')], Low: 20 },
          MicrophoneAssignment: {
            Type: 'Ethernet', Connectors: serials.map(Serial => ({ Serial, SubId: [1] }))
          },
          Assets: { Camera: { InputConnector: node + 1, Layout: 'Equal' } }
        });
      }
    }
    if (nodes.length && presenter && DWS.PRESENTER_MIC && DWS.PRESENTER_MIC !== 'None') {
      const type = presenterType();
      const label = type === 'USBInterface' ? 'USB' : type ? 'ANALOG' : 'ETHERNET';
      zones.push({
        Label: 'PRESENTER ' + label,
        Independent_Threshold: type ? { High: 20, Low: 10 } : { High: 30, Low: 20 },
        Independent_Rate: type ? 200 : 500,
        MicrophoneAssignment: {
          Type: type || 'Ethernet',
          Connectors: type ? [{ Id: 1 }] : [{ Serial: DWS.PRESENTER_MIC, SubId: [1] }]
        },
        Assets: {}
      });
    }
    return {
      Settings: { Sample: { Size: 4, Rate_In_Ms: 500, Mode: 'Snapshot' }, VoiceActivityDetection: 'On' },
      Zones: zones
    };
  }

  /** @type {Function|undefined} One SAM callback per call. */
  let monitoringHandler;
  /** @type {boolean} SAM retains the callback across profile changes. */
  let monitoringStarted = false;
  /** @type {boolean} Block activity until profile setup succeeds. */
  let monitoringPending = false;
  /** @type {MonitoringRecovery|undefined} Retired on rebuild or hangup. */
  let monitoringRecovery;

  /** @returns {void} Cancel pending retries and unsubscribe before replacing the profile. */
  function clearMonitoringRetry() {
    const recovery = monitoringRecovery;
    monitoringRecovery = undefined;
    if (!recovery) return;
    clearTimeout(recovery.timer);
    recovery.unsubscribe();
  }

  /**
   * @param {number} generation
   * @param {object} config
   * @returns {MonitoringRecovery} Listen for requested microphones until setup succeeds or the call ends.
   * @roomosxapi [Status.Peripherals.ConnectedDevice](https://roomos.cisco.com/xapi/Status.Peripherals.ConnectedDevice/)
   */
  function watchMonitoring(generation, config) {
    const recovery = { generation };
    monitoringRecovery = recovery;
    recovery.unsubscribe = xapi.Status.Peripherals.ConnectedDevice.on(device => {
      if (!device || device.Type !== 'AudioMicrophone' || device.Status !== 'Connected' || !device.SerialNumber) return;
      const requested = config.Zones.some(zone =>
        zone.MicrophoneAssignment.Connectors.some(mic => mic.Serial === device.SerialNumber));
      const audience = audienceEnabled === undefined && [0, ...participatingNodes(readWorkspace())].some(node =>
        DWS[(node ? 'NODE' + node : 'PRIMARY') + '_MICS'].includes(device.SerialNumber));
      if (requested || audience || ((presenterEnabled === undefined || recovery.presenterPending) && device.SerialNumber === DWS.PRESENTER_MIC)) {
        return retryMonitoring(recovery, 0);
      }
    });
    return recovery;
  }

  /** @returns {boolean} Whether a configured group still needs routing evidence. */
  function unresolvedMicrophones() {
    return audienceEnabled === undefined || (hasPresenter() && presenterEnabled === undefined);
  }

  /** @returns {Promise<boolean>} False until the returning presenter matches its installed stream. */
  async function presenterStreamReady() {
    try {
      const device = connectedMicrophone(await xapi.Status.Peripherals.ConnectedDevice.get(), DWS.PRESENTER_MIC);
      return !!device && ethernetInput(await xapi.Status.Audio.Input.Connectors.Ethernet.get(), device) === presenterConnectorId;
    } catch (error) {
      return false;
    }
  }

  /**
   * @param {object} recovery Active monitoring subscription and call generation.
   * @param {number} attempt Current retry number.
   * @returns {Promise<void>} Refresh controls from observed routing while this call owns recovery.
   */
  function retryMonitoring(recovery, attempt) {
    return queueAudio(async () => {
      const current = () => recovery === monitoringRecovery && currentCall(recovery.generation);
      const hadAudience = audienceEnabled === true && !monitoringPending;
      let changed = false;
      // Resolve the presenter first so a newly identified fixed input is excluded
      // from the audience read. Neither observation may change physical routing.
      for (const audience of [false, true]) {
        if (!current()) return;
        if (audience ? audienceEnabled !== undefined : !hasPresenter() || presenterEnabled !== undefined) continue;
        const observed = await microphoneState(audience).catch(() => undefined);
        if (!current()) return;
        if (observed === undefined) continue;
        if (audience) audienceEnabled = observed;
        else presenterEnabled = observed;
        changed = true;
        await showMicrophone(audience, observed, DWS.OS_MODE !== 'RoomOS')
          .catch(() => console.warn('DWS: Could not update microphone controls.'));
      }
      if (!current()) return;
      // A connected device may still lack a readable stream. Leave working
      // audience meters alone while waiting for the installed input to return.
      if (hadAudience && presenterEnabled && !presenterType() && (changed || recovery.presenterPending)) {
        const ready = await presenterStreamReady();
        if (!current()) return;
        if (!ready) {
          recovery.presenterPending = true;
          return scheduleMonitoringRetry(recovery, attempt);
        }
      }
      if (changed || monitoringPending || recovery.presenterPending) return setupCallMonitoring(attempt);
      // Do not retire working meters just to retry an unavailable group.
      if (unresolvedMicrophones()) scheduleMonitoringRetry(recovery, attempt);
    }).catch(() => console.warn('DWS: Could not resume microphone monitoring.'));
  }

  /**
   * @param {MonitoringRecovery} recovery
   * @param {number} attempt
   * @returns {void} Retry at three-second intervals up to three times for this call.
   */
  function scheduleMonitoringRetry(recovery, attempt) {
    clearTimeout(recovery.timer);
    if (attempt < 3 && monitoringRecovery === recovery && currentCall(recovery.generation)) {
      recovery.timer = setTimeout(() => retryMonitoring(recovery, attempt + 1), 3000);
    }
  }

  /**
   * @param {number} [attempt] Recovery attempt, zero for initial setup.
   * @returns {Promise<void>} Start available zones or stop if this call has ended.
   * @throws {Error} Monitoring failed after arming recovery.
   */
  async function setupCallMonitoring(attempt = 0) {
    const generation = readGeneration();
    if (!currentCall(generation)) return;
    monitoringPending = true;
    clearMonitoringRetry();
    const config = buildSAMConfig(readWorkspace());
    // Arm recovery before SAM retires its own listener and reads the inventory.
    const recovery = watchMonitoring(generation, config);
    try {
      // A profile rebuild can follow a disconnect during an established call.
      // Keep the fixed input reserved, but omit an unavailable presenter.
      let profile = config;
      if (presenterEnabled === true && hasPresenter() && !presenterType()) {
        const connected = await ethernetPresenter().catch(() => undefined);
        if (!currentCall(generation)) return;
        if (!connected) {
          presenterEnabled = undefined;
          profile = buildSAMConfig(readWorkspace());
          if (monitoringStarted) await showMicrophone(false, undefined, DWS.OS_MODE !== 'RoomOS')
            .catch(() => console.warn('DWS: Could not update presenter controls.'));
          if (!currentCall(generation)) return;
        }
      }
      /**
       * @param {object} requested SAM profile for this call.
       * @returns {Promise<void>} Reuse the callback when Setup restarted the meters.
       * @throws {Error} Invalid profile or meter failure.
       */
      const start = async requested => {
        await SAM.Setup(requested);
        if (!currentCall(generation) || monitoringStarted) return;
        if (!monitoringHandler) monitoringHandler = (event, current) => {
          if (currentCall(generation)) return onActivity(event, current);
        };
        await SAM.Start(monitoringHandler);
        monitoringStarted = true;
      };
      try {
        await start(profile);
      } catch (error) {
        // Setup retires the previous meters. A reconnect can precede stream
        // availability, or the presenter meter itself may reject Start.
        if (!currentCall(generation) || !audienceEnabled || !presenterEnabled ||
            !hasPresenter() || presenterType()) throw error;
        recovery.presenterPending = true;
        await start(buildSAMConfig(readWorkspace(), true, false));
        console.warn('DWS: Audience monitoring resumed without the presenter meter.');
      }
      if (!currentCall(generation)) return;
      monitoringPending = false;
      if (recovery.presenterPending || unresolvedMicrophones()) {
        scheduleMonitoringRetry(recovery, attempt);
      } else clearMonitoringRetry();
    } catch (error) {
      scheduleMonitoringRetry(recovery, attempt);
      throw error;
    }
  }

  /** @returns {Promise<void>} Retire recovery, stop meters and restore routing before the next call. */
  async function stopCallAudio() {
    try {
      clearMonitoringRetry();
      monitoringHandler = undefined;
      monitoringStarted = false;
      monitoringPending = false;
      await SAM.Stop();
    } catch (error) {
      await audioFailure('Could not stop all microphone meters.');
    }
    try {
      await restoreMicrophones();
    } catch (error) {
      await observeMicrophones();
      await audioFailure('Could not restore microphone routing after the call.');
    }
  }

  /**
   * @param {{group: string, enabled: boolean, origin: string}} request Audience or presenter action from a panel or widget.
   * @returns {Promise<void>|undefined} Queued routing and feedback, or no work for unavailable controls.
   */
  function setMicrophone({ group, enabled, origin }) {
    if (!['audience', 'presenter'].includes(group) || typeof enabled !== 'boolean' || !['panel', 'widget'].includes(origin)) return;
    const audience = group === 'audience';
    const generation = readGeneration();
    if (!currentCall(generation) || (!audience && !hasPresenter())) return;
    if (origin === 'panel' && !microphonePairReady(audience ? 'dws_audience' : 'dws_wireless')) return;
    return queueAudio(async () => {
      if (!currentCall(generation)) return;
      try {
        if (audience) await routeAudience(enabled, generation);
        else await routePresenter(enabled, generation);
      } catch (error) {
        console.warn('DWS: Verifying microphone routing after a command failure.');
      }
      if (!currentCall(generation)) return;
      let observed;
      try {
        observed = await microphoneState(audience);
      } catch (error) {
        console.warn('DWS: Microphone routing unavailable.');
      }
      if (!currentCall(generation)) return;
      if (audience) audienceEnabled = observed;
      else presenterEnabled = observed;
      try {
        await showMicrophone(audience, observed, origin === 'widget');
      } catch (error) {
        await audioFailure('Could not update microphone controls. Check the audio inputs.', 0);
      }
      if (observed !== enabled) await audioFailure(observed === undefined ?
        'Microphone routing unknown. Check the audio inputs.' : 'Could not change the microphone. Check its audio input.');
      await setupCallMonitoring();
    }).catch(() => audioFailure('Could not update microphone controls or audio monitoring.'));
  }

  /**
   * @param {boolean} [splitting]
   * @param {number} [generation]
   * @returns {Promise<void>} Restore presenter then audience inside the owning queue operation.
   * @throws {Error} Required input missing or routing failed.
   */
  async function restoreMicrophones(splitting = false, generation) {
    if (splitting && hasPresenter() && !presenterType() && !(await ethernetPresenter(true))) {
      // The stationary presenter is absent. Avoid guessing which input to
      // reconnect. Only the installed Primary audience can remain after Split.
      await reconcileReinforcement(false);
      return;
    }
    try {
      const combined = !splitting && participatingNodes(readWorkspace()).length > 0;
      await reconcileReinforcement(true, generation, combined ? true : undefined);
      const presenterId = await ethernetPresenter();
      if (presenterId) {
        await moveConnector(await readInputs(), 'Ethernet.' + presenterId, 1, generation);
      }
    } finally {
      await routeAudience(true, generation);
    }
    requireCurrentCall(generation);
    await observeMicrophones();
    if (audienceEnabled === false || (hasPresenter() && presenterEnabled === false)) {
      await audioFailure('Could not restore microphone routing. Check the audio inputs.');
    }
  }

  //====================================//
  //   PRIMARY DELAY CHANGING FUNCTION  //
  //====================================//
  /**
   * @returns {object[]} Delay settings for the configured Primary platform.
   * @roomosxapi [Config.Audio.Output.ARC.Delay.DelayMs](https://roomos.cisco.com/xapi/Config.Audio.Output.ARC.Delay.DelayMs/)
   * @roomosxapi [Config.Audio.Output.HDMI.Delay.DelayMs](https://roomos.cisco.com/xapi/Config.Audio.Output.HDMI.Delay.DelayMs/)
   * @roomosxapi [Config.Audio.Output.Line.Delay.DelayMs](https://roomos.cisco.com/xapi/Config.Audio.Output.Line.Delay.DelayMs/)
   * @roomosxapi [Config.Audio.Output.USBInterface.Delay.DelayMs](https://roomos.cisco.com/xapi/Config.Audio.Output.USBInterface.Delay.DelayMs/)
   */
  function delayOutputs() {
    const output = xapi.Config.Audio.Output;
    const levels = [output.ARC[1], output.HDMI[2], output.HDMI[3]];
    const lines = DWS.PLATFORM === 'Codec Pro' ? 6 : DWS.PLATFORM === 'Codec Pro G2' ? 2 : 1;
    for (let i = 1; i <= lines; i++) levels.push(output.Line[i]);
    levels.push(output.USBInterface[1]);
    return levels.map(level => level.Delay.DelayMs);
  }

  /**
   * @param {number} expected
   * @returns {Promise<boolean>} Whether every output matches the expected milliseconds.
   * @throws {Error} Unreadable output.
   */
  async function delayVerified(expected) {
    const delays = await Promise.all(delayOutputs().map(output => output.get()));
    return delays.every(value => String(value) === String(expected));
  }

  /** @type {boolean} Retry unverified delay on the next settings save. */
  let delayPending = false;

  /**
   * @param {number} newDelay
   * @returns {Promise<boolean>} True after applying and verifying the delay in milliseconds, false to retry on save.
   */
  async function setPrimaryDelay(newDelay)
  {
    try
    {
      for (const output of delayOutputs()) await checkedResponse(output.set(newDelay));
      await verifyReadback(() => delayVerified(newDelay), 'Output delay unconfirmed');
      delayPending = false;
      console.debug('DWS: Primary output delay modified successfully.')
      return true;
    }
    catch (error)
    {
      delayPending = true;
      console.error('DWS: Failed to modify output delay.');
      return false;
    }
  }

  /**
   * @param {object} draft
   * @returns {Promise<void>} Apply the persisted draft inside the settings save operation and report failures.
   */
  async function applySavedSettings(draft) {
    const delayChanged = delayPending || DWS.PRIMARY_DELAY !== draft.PRIMARY_DELAY;
    const thresholdsChanged = ['MICS_HIGH_PRI', 'MICS_HIGH_NODE1', 'MICS_HIGH_NODE2'].some(key => DWS[key] !== draft[key]);
    Object.assign(DWS, draft);
    const combined = participatingNodes(readWorkspace()).length > 0;
    const delayOk = !combined || !delayChanged || await setPrimaryDelay(draft.PRIMARY_DELAY);
    let monitoringOk = true;
    if ((thresholdsChanged || monitoringPending) && combined && isCallActive()) {
      try {
        await setupCallMonitoring();
      } catch (error) {
        monitoringOk = false;
      }
    }
    try {
      if (presenterType() && presenterEnabled === undefined) throw new Error('Presenter routing unknown');
      await reconcileReinforcement(presenterEnabled, undefined, combined);
    } catch (error) {
      return audioFailure('Settings saved, but presenter reinforcement could not be applied. Check input group 416.');
    }
    if (!monitoringOk) return audioFailure('Settings saved, but microphone monitoring could not be updated.');
    if (!delayOk) return audioFailure('Settings saved, but the output delay could not be applied.');
    await xapi.Command.UserInterface.Message.Alert.Display({ Duration: '5', Title:"Saved Succesfully", Text: "Configuration changes have been saved."})
      .catch(() => console.warn('DWS: Could not display save confirmation.'));
    console.debug('DWS: Configuration updated successfully.');
  }

  /**
   * Restore the active call's routing once, preserving in-progress mute choices.
   * @param {number} generation
   * @param {boolean} preserveCallRouting
   * @returns {Promise<void>} Observe routing on restart or restore defaults for a fresh call.
   */
  async function initializeCallAudio(generation, preserveCallRouting) {
    if (!currentCall(generation)) return;
    try {
      if (preserveCallRouting) await observeMicrophones();
      else await restoreMicrophones(false, generation);
    } catch (error) {
      if (!currentCall(generation)) return;
      await observeMicrophones();
    }
  }

  /**
   * Start the call profile after routing and camera verification.
   * @param {number} generation
   * @returns {Promise<void>} Start SAM or report failed setup while the call still owns routing.
   */
  async function initializeCallMonitoring(generation) {
    if (!currentCall(generation)) return;
    try {
      await setupCallMonitoring();
    } catch (error) {
      if (!currentCall(generation)) return;
      await observeMicrophones();
      await audioFailure('Could not start microphone monitoring.');
    }
  }

  /**
   * @param {boolean} audience False selects the presenter group.
   * @returns {boolean|undefined} Verified routing or unknown for unavailable groups.
   */
  function readMicrophone(audience) {
    return audience ? audienceEnabled : hasPresenter() ? presenterEnabled : undefined;
  }

  /**
   * @param {boolean} speaking Whether the activity came from the presenter.
   * @returns {boolean} Only a verified enabled group can select a camera.
   */
  function acceptsActivity(speaking) {
    return !monitoringPending && readMicrophone(!speaking) === true;
  }

  /**
   * @param {boolean} split Target operation.
   * @returns {Promise<object[]|undefined>} Output snapshot only for a single expected HDMI owner.
   * @throws {Error} Unreadable or malformed output inventory.
   */
  async function readRoutedOutputs(split) {
    const outputs = await xapi.Status.Audio.Output.LocalOutput.get();
    const owners = outputs.filter(group => connectors(group).includes('HDMI.1'));
    if (owners.length === 1 && Number(owners[0].id) === (split ? 2 : 905)) return outputs;
  }

  /**
   * @param {string} target Combined workspace being staged.
   * @returns {Promise<void>} Validate the full profile before final peripheral readback.
   * @throws {Error} SAM could not resolve the target profile.
   */
  function prepareMonitoring(target) {
    return queueAudio(() => SAM.Setup(buildSAMConfig(target, true, true)));
  }

  return {
    queueAudio, waitForAudio: () => audioPending, readMicrophone, acceptsActivity,
    hasEthernetPresenter: () => hasPresenter() && !presenterType(),
    microphonesRestored: () => audienceEnabled && (!hasPresenter() || presenterEnabled),
    configuredReinforcementGain, audioFailure, applySavedSettings, setMicrophone,
    delayVerified, readRoutedOutputs, verifyMicrophoneRouting, prepareMonitoring,
    initializeAudio: preserve => queueAudio(() => initializeAudio(preserve)),
    routeHDMI: target => queueAudio(() => routeHDMI(target)),
    setPrimaryDelay: delay => queueAudio(() => setPrimaryDelay(delay)),
    restoreMicrophones: split => queueAudio(() => restoreMicrophones(split)),
    initializeCallAudio: (generation, preserve) => queueAudio(() => initializeCallAudio(generation, preserve)),
    initializeCallMonitoring: generation => queueAudio(() => initializeCallMonitoring(generation)),
    stopCallAudio: () => queueAudio(stopCallAudio)
  };
}
