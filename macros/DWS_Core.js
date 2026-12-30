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

import xapi from 'xapi';
import { createCommunication } from './DWS_Communication';
import { createSwitch } from './DWS_Switch';
import { createStorage } from './DWS_Storage';
import { createPeripherals } from './DWS_Peripherals';
import { createUI } from './DWS_UI';
import { createAudioRouting } from './DWS_AudioRouting';
import { createCamera } from './DWS_Camera';
import { createWorkspace } from './DWS_Workspace';
import { createNavigator } from './DWS_Navigator';
import DWS from './DWS_Config';
import SAVED_STATE from './DWS_State';

const HTTP_ATTEMPTS = 3;
const linkLocalSwitch = createSwitch({ xapi, config: DWS, httpRequest, checkedResponse, retryDelay, attempts: HTTP_ATTEMPTS });
/** @param {string} state Workspace state. @returns {number[]} Participating Nodes in installation order. */
const participatingNodes = state => workspace.participatingNodes(state);
const storage = createStorage({ xapi, config: DWS, participatingNodes });
const communication = createCommunication({ xapi, config: DWS, httpRequest });
const MIN_REINFORCEMENT_GAIN = -54;
const MAX_REINFORCEMENT_GAIN = 0;
const ui = createUI({
  xapi, config: DWS, checkedResponse, verifyReadback,
  queueAudio: operation => audio.queueAudio(operation),
  waitForAudio: () => audio.waitForAudio(),
  readCallSuffix: () => callSuffix,
  readPendingPair: name => callSetup && callSetup.pendingPairs.get(name),
  readMicrophone: audience => audio.readMicrophone(audience)
});
const audio = createAudioRouting({
  xapi, config: DWS, checkedResponse, verifyReadback, participatingNodes, currentCall,
  readWorkspace: () => workspace.state, readGeneration: () => callGeneration,
  isCallActive: () => callActive, onActivity: (event, current) => camera.handleSAMEvents(event, current),
  showMicrophone: ui.showMicrophone, microphonePairReady: ui.microphonePairReady,
  minGain: MIN_REINFORCEMENT_GAIN, maxGain: MAX_REINFORCEMENT_GAIN
});
const camera = createCamera({
  xapi, config: DWS, checkedResponse, verifyReadback, startupAlert, currentCall,
  participatingNodes, sendControl, sendToCombinedNodes, attempts: HTTP_ATTEMPTS,
  displayCameraMode: ui.displayCameraMode, callControlId: ui.callControlId,
  acceptsActivity: audio.acceptsActivity,
  room: {
    get state() { return workspace.state; },
    get transition() { return workspace.transition; },
    get revision() { return workspace.revision; }
  },
  calls: {
    get generation() { return callGeneration; },
    get startRevision() { return callStartRevision; },
    get active() { return callActive; },
    get settingUp() { return !!callSetup; },
    get paused() { return !!cameraPause; },
    pause: entry => { cameraPause = entry; },
    resume: resumeCamera, deferSelection
  }
});
const peripherals = createPeripherals({
  config: DWS,
  readPrimary: () => xapi.Status.Peripherals.ConnectedDevice.get(),
  readNodeXML: communication.readNodeXML,
  hasEthernetPresenter: audio.hasEthernetPresenter,
  configureNavigator: params => checkedResponse(xapi.Command.Peripherals.TouchPanel.Configure(params))
});

// Resolve membership and live room state only after all services are wired.
const workspace = createWorkspace({
  xapi, config: DWS, navigatorManager: createNavigator(xapi, DWS), initialState: SAVED_STATE.STATE, checkedResponse,
  linkLocalSwitch, storage, communication, peripherals, ui, audio, camera,
  retryDelay, attempts: HTTP_ATTEMPTS, restoreWorkspace, handleCallStatus, syncStandby,
  canRequest: () => !pendingCalls && !callActive && !cameraPause && !savingSettings,
  hasSettingsSession: () => !!settingsSession, lockSettings
});

//===========================//
//  INITIALIZATION FUNCTION  //
//===========================//
/** @returns {boolean} Whether the generated configuration and saved workspace state permit startup. */
function validConfiguration() {
  const three = DWS.NWAY === 'Three Way';
  if (!linkLocalSwitch.supportsTopology()) return false;
  if (!['RoomOS', 'MTR'].includes(DWS.OS_MODE) || !['On', 'Off'].includes(DWS.REINFORCEMENT)) return false;
  if (workspace.state !== 'Split' && !participatingNodes(workspace.state).length) return false;
  if (!communication.validNodeHost(DWS.NODE1_HOST) || (three && (!communication.validNodeHost(DWS.NODE2_HOST) ||
      DWS.NODE2_HOST.toLowerCase() === DWS.NODE1_HOST.toLowerCase()))) return false;
  if (!Number.isInteger(DWS.PRIMARY_DELAY) || DWS.PRIMARY_DELAY < 0 || DWS.PRIMARY_DELAY > 290) return false;
  const levels = [DWS.MICS_HIGH_PRI, DWS.MICS_HIGH_NODE1];
  if (three) levels.push(DWS.MICS_HIGH_NODE2);
  return levels.every(value => Number.isInteger(value) && value > 20 && value <= 100);
}

async function stopPrimary(Title, Text, Duration) {
  console.error('DWS: ' + Title);
  const ui = xapi.Command.UserInterface;
  const actions = [
    () => ui.Message.Alert.Display({ Duration, Title, Text }),
    () => ui.Extensions.Panel.Remove({ PanelId: 'dws_controls' }),
    () => ui.Extensions.Panel.Remove({ PanelId: 'dws_advanced' }),
    () => xapi.Command.Macros.Macro.Deactivate({ Name: 'DWS_Core' })
  ];
  for (const action of actions) {
    try { await action(); } catch (error) { console.warn('DWS: Could not complete startup cleanup.'); }
  }
}

/**
 * @returns {Promise<void>} Start once, restoring the saved workspace or its recovery lock.
 * @throws {Error} Required device setup failed.
 */
async function init()
{
  console.log ("DWS: Starting up as Primary Node.");
  if (!['Codec Pro', 'Codec Pro G2', 'Room Kit EQ'].includes(DWS.PLATFORM)) {
    return stopPrimary('Unsupported Product Platform', 'The Divisible Workspace Blueprint is only supported on Codec Pro, Pro G2 and Codec EQ.', '0');
  }
  if (!validConfiguration()) {
    return stopPrimary('Invalid workspace configuration', 'Check DWS_State and installation settings', '0');
  }
  if (DWS.PLATFORM === 'Room Kit EQ') {
    let installed;
    try {
      installed = await xapi.Status.SystemUnit.Software.OptionKeys.AVIntegrator.get();
    } catch (error) {
      console.warn('DWS: Could not verify AV Integrator.');
    }
    if (installed !== true && installed !== 'True') {
      return stopPrimary('Error: Missing AV Integrator Option Key', 'The Divisible Workspace Blueprint requires the AV Integrator option key for the primary Codec EQ.', '60');
    }
  }

  const recovering = SAVED_STATE.PENDING !== undefined;
  if (recovering) workspace.lockRecovery(SAVED_STATE.PENDING);
  startingWorkspace = !recovering;
  startCallListener();

  await camera.registerCameraListeners();
  if (recovering) await camera.guardPendingCamera(workspace.transition);
  await ui.recoverSettingsMenu();
  await ui.createPanels('HideCall');

  // START LINK LOCAL SWITCH REPORTING TO CONTROL HUB
  try {
    await checkedResponse(xapi.Config.Peripherals.Profile.ControlSystems.set('1'));
  } catch (error) {
    console.warn('DWS: Could not set the control system count.');
  }
  registerLinkLocal();

  if (recovering) {
    registerWorkspaceListeners();
    await ui.createPanels("Locked");
    await workspace.recoverWorkspace();
  } else {
    await startVerifiedWorkspace();
  }
}

/** Setup waiting for verified input 1. The user retains video mute control. */
let cameraPause;

/**
 * Restore the workspace after isolation, retaining a recoverable checkpoint on failure.
 * @returns {Promise<void>} Publish readiness only after verified Split controls and listeners.
 * @throws {Error} Required restoration failed.
 */
async function startVerifiedWorkspace() {
  if (!(await camera.checkCallCamera(undefined, 'startup'))) {
    // A failed checkpoint repair may have left only the completed record.
    if (!workspace.lockLastPrimary(SAVED_STATE.LAST_PRIMARY, startupCalls)) return;
    cameraPause = undefined;
    startingWorkspace = false;
    registerWorkspaceListeners();
    await ui.createPanels('Locked');
    return workspace.recoverWorkspace('Primary camera unconfirmed');
  }
  cameraPause = undefined;
  const controlsReady = await restoreWorkspace();
  registerWorkspaceListeners();
  // A paused camera can resume here after init has already returned.
  if (controlsReady && !workspace.transition && !cameraPause && workspace.state === 'Split') {
    console.log('DWS: Primary startup readiness verified.');
  }
}

/**
 * @returns {Promise<boolean|undefined>} Split control readiness, or no readiness on Combined or failed publication.
 * @throws {Error} Required routing or audio setup failed.
 */
async function restoreWorkspace() {
  await camera.setDefaultSpeakerTrack();
  const combined = participatingNodes(workspace.state).length > 0;
  let calls;
  if (combined && !workspace.transition) {
    try { calls = await xapi.Status.SystemUnit.State.NumberOfActiveCalls.get(); }
    catch (error) { console.warn('DWS: Could not determine initial call state.'); }
    preserveCallRouting = startupHangup || String(startupCalls === undefined ? calls : startupCalls) !== '0';
  }
  const reinforcementReady = await audio.initializeAudio(preserveCallRouting);
  const settingsReady = await ui.createPanels('Locked');
  const nodes = participatingNodes(workspace.state);
  await audio.setPrimaryDelay(nodes.length ? DWS.PRIMARY_DELAY : 0);
  const controlsReady = await ui.createPanels(nodes.length ? 'Combined' : 'Split', workspace.state);
  startingWorkspace = false;
  if (startupCalls !== undefined) calls = startupCalls;
  startupCalls = undefined;
  const cleanup = startupHangup && preserveCallRouting ? handleCallStatus('0', true) : undefined;
  startupHangup = false;
  if (Number(calls) > 0) await handleCallStatus(calls);
  else await cleanup;
  if (nodes.length) {
    if (!callActive && DWS.OS_MODE === 'RoomOS' && DWS.COMBINED_BANNER) {
      await previewBanner(false);
    }
    return;
  }
  for (const id of DWS.NWAY === 'Three Way' ? [2, 3] : [2]) {
    const input = xapi.Config.Video.Input.Connector[id];
    try {
      await checkedResponse(DWS.OS_MODE === 'RoomOS' ? input.InputSourceType.set('other') : input.Name.set('Disabled: Reserved Input'));
    } catch (error) {
      console.warn('DWS: Could not reserve camera input ' + id);
    }
  }
  try {
    await ui.setWidget({ WidgetId: 'dws_state', Value: 'Split' });
    return reinforcementReady && settingsReady && controlsReady;
  } catch (error) {
    console.warn('DWS: Could not display Split status.');
  }
}

/**
 * @param {boolean} sharing Whether to clear the Combined banner during preview.
 * @returns {Promise<void>} Ignore inactive workspaces and log display failures.
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Video.Graphics.Clear/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Video.Graphics.Text.Display/
 */
async function previewBanner(sharing) {
  if (workspace.transition || DWS.OS_MODE !== 'RoomOS' || !participatingNodes(workspace.state).length) return;
  if (!DWS.COMBINED_BANNER || callActive) return;
  try {
    if (sharing) await checkedResponse(xapi.Command.Video.Graphics.Clear({ Target: 'LocalOutput' }));
    else await workspace.displayCombinedBanner();
  } catch (error) {
    console.warn('DWS: Could not update the Combined banner.');
  }
}

/** Order standby events at the Primary before starting asynchronous session reads. */
let standbySequence = 0;
let standbyMonitor;
let checkingStandby = false;

/** Relay a fresh state only to members of this workspace revision. */
function relayStandby(state, nodes = participatingNodes(workspace.state)) {
  // EnteringStandby can be interrupted. Wait for confirmed Standby before sleeping Nodes.
  const message = state === 'Off' ? 'Awake' : state === 'Halfwake' || state === 'Standby' ? state : undefined;
  if (!message || !nodes.length || workspace.transition) return;
  standbySequence = Math.max(Date.now(), standbySequence + 1);
  const sequence = standbySequence;
  return sendToCombinedNodes('Standby:' + sequence + ':' + message, () => sequence === standbySequence, HTTP_ATTEMPTS, nodes)
    .catch(() => console.warn('DWS: Could not relay standby state.'));
}

/**
 * Recover a missed wake with fresh status evidence, never by replaying a POST.
 * @roomosxapi https://roomos.cisco.com/xapi/Status.Standby.State/
 */
async function checkNodeWake() {
  if (checkingStandby || workspace.transition) return;
  const sequence = standbySequence;
  const current = () => !workspace.transition && sequence === standbySequence;
  checkingStandby = true;
  try {
    const state = await xapi.Status.Standby.State.get();
    if (!current() || (state !== 'Off' && state !== 'Halfwake')) return;
    const nodes = participatingNodes(workspace.state);
    const states = await Promise.all(nodes.map(communication.nodeStandby));
    const sleeping = nodes.filter((node, index) => states[index] === 'Standby' || states[index] === 'EnteringStandby' ||
      (state === 'Off' && states[index] === 'Halfwake'));
    if (current() && sleeping.length) await relayStandby(state, sleeping);
  } catch (error) {
    console.warn('DWS: Could not check Combined standby state.');
  } finally {
    checkingStandby = false;
  }
}

/** Read after listener registration and lock release to cover missed changes. */
async function syncStandby() {
  const sequence = ++standbySequence;
  if (standbyMonitor !== undefined) clearInterval(standbyMonitor);
  standbyMonitor = undefined;
  if (workspace.transition || !participatingNodes(workspace.state).length) return;
  standbyMonitor = setInterval(checkNodeWake, 30000);
  try {
    const state = await xapi.Status.Standby.State.get();
    if (sequence === standbySequence) await relayStandby(state);
  } catch (error) {
    console.warn('DWS: Could not read Primary standby state.');
  }
}

/** @returns {void} Register once after startup has established the workspace lock or restored controls. */
function registerWorkspaceListeners() {
  xapi.Event.PresentationPreviewStarted.on(() => {
    workspace.noteActivity();
    return previewBanner(true);
  });
  xapi.Event.PresentationPreviewStopped.on(() => previewBanner(false));

  //=====================================//
  //  EVENT LISTENER FOR STANDBY STATES  //
  //=====================================//
  xapi.Status.Standby.State.on(state => relayStandby(state));
  syncStandby();

  xapi.Event.UserInterface.Extensions.Panel.Clicked.on(handleCallButton);
  xapi.Event.UserInterface.Extensions.Widget.Action.on(handleWidget);
}

/** @type {string} Current control suffix, retained until cleanup finishes. */
let callSuffix = '';

/**
 * @param {object} event Panel click with a call-specific PanelId.
 * @returns {Promise<*>|undefined} Current action or no work for stale or unavailable controls.
 */
function handleCallButton(event) {
  if (workspace.transition) return;
  const id = ui.currentControl(event.PanelId);
  if (id === 'dws_audience_disabled' || id === 'dws_audience_enabled') {
    return audio.setMicrophone({ group: 'audience', enabled: id === 'dws_audience_disabled', origin: 'panel' });
  }
  if (id === 'dws_wireless_disabled' || id === 'dws_wireless_enabled') {
    return audio.setMicrophone({ group: 'presenter', enabled: id === 'dws_wireless_disabled', origin: 'panel' });
  }
  const modes = { dws_automation_disabled: 'auto', dws_automation_enabled: 'manual', dws_fixed_sxs: 'sxs', dws_fixed_randp: 'randp' };
  if (modes[id]) return camera.selectCameraMode(modes[id], event);
}

/**
 * @param {object} event Widget action with controller identity when supplied.
 * @returns {Promise<*>|undefined} Dispatched work, or no asynchronous action.
 */
function handleWidget(event) {
  const { Type, WidgetId, Value, PeripheralId } = event;
  if (Type !== 'released' && Type !== 'changed') return;
  if (workspace.transition) return workspace.handlePendingWidget(event);
  if (WidgetId === 'dws_unlock' || String(WidgetId).startsWith('dws_adv_')) {
    const owner = settingsSession;
    return handleSettings(event).catch(() => settingsFailure(owner));
  }
  if (WidgetId === 'dws_combine') return workspace.requestTransition('Combine', PeripheralId);
  if (WidgetId === 'dws_split') return workspace.requestTransition('Split', PeripheralId);
  const control = ui.currentControl(WidgetId);
  if (control === 'dws_incall_camera') return camera.selectCameraMode(Value, event);
  if (Value !== 'on' && Value !== 'off') return;
  if (WidgetId === 'dws_combine_node1' || WidgetId === 'dws_combine_node2') {
    return workspace.selectNode(WidgetId, Value);
  }
  if (control === 'dws_incall_audience' || control === 'dws_incall_presenter') {
    const group = control === 'dws_incall_audience' ? 'audience' : 'presenter';
    return audio.setMicrophone({ group, enabled: Value === 'on', origin: 'widget' });
  }
}

//============================//
//   ADVANCED PANEL TRIGGER   //
//============================//
const SETTINGS_TIMEOUT = 5 * 60 * 1000;
const settingSpinners = {
  dws_adv_reinforce_gain: ['REINFORCEMENT_GAIN', MIN_REINFORCEMENT_GAIN, MAX_REINFORCEMENT_GAIN],
  dws_adv_primary_delay: ['PRIMARY_DELAY', 0, 290],
  dws_adv_primary_high: ['MICS_HIGH_PRI', 21, 100],
  dws_adv_node1_high: ['MICS_HIGH_NODE1', 21, 100],
  dws_adv_node2_high: ['MICS_HIGH_NODE2', 21, 100]
};
let settingsSession;
let settingsSequence = 0;
let savingSettings = false;

function settingsId() {
  return 'adv_' + Date.now() + '_' + (++settingsSequence);
}

/**
 * @returns {Promise<boolean>|undefined} Invalidate the session before restoring the locked panel, if open.
 */
function lockSettings() {
  const session = settingsSession;
  if (!session) return;
  settingsSession = undefined;
  clearTimeout(session.timer);
  if (session.draft) return ui.createPanels('Locked');
}

function renewSettings(session) {
  clearTimeout(session.timer);
  session.expires = Date.now() + SETTINGS_TIMEOUT;
  session.timer = setTimeout(() => {
    if (session === settingsSession) return lockSettings();
  }, SETTINGS_TIMEOUT);
}

function settingsController(event) {
  // Some controllers omit the optional ID for the entire interaction.
  // Never let an identified session switch to the anonymous path or vice versa.
  const id = event.PeripheralId;
  if (id === undefined || id === '') return '';
  return typeof id === 'string' && id.trim() === id ? id : undefined;
}

/**
 * @param {object} event Settings event with optional controller ID.
 * @returns {object|undefined} Matching unexpired session outside a transition.
 */
function currentSettings(event) {
  const session = settingsSession;
  if (!session || workspace.transition || session.peripheral !== settingsController(event)) return;
  if (Date.now() < session.expires) return session;
  lockSettings();
}

function settingsFailure(session) {
  if (!session || session !== settingsSession) return;
  console.warn('DWS: Could not update Advanced Settings.');
  const locked = lockSettings();
  if (!savingSettings) return locked;
  return Promise.all([locked, xapi.Command.UserInterface.Message.Alert.Display({
    Title: 'Advanced Settings', Text: 'Settings could not be verified. Unlock and try again.', Duration: 15
  }).catch(() => console.warn('DWS: Could not display settings warning.'))]);
}

// Widget IDs are shared by successive unlocks. Drain an issued write before
// a new session paints the same controls, without waiting for stale reads.
let settingsWrite = Promise.resolve();

/** RoomOS toggles use lowercase values. Keep the saved configuration's On/Off spelling. */
function settingsWidgetValue(draft, key) {
  const value = String(draft[key]);
  return key === 'REINFORCEMENT' ? value.toLowerCase() : value;
}

/**
 * @param {object} session Controller session owning the draft.
 * @param {string} WidgetId Shared settings widget ID.
 * @param {string} key Draft property to display.
 * @returns {Promise<void|boolean>} Verify current feedback or relock the owning session on failure.
 */
function updateSettingsWidget(session, WidgetId, key) {
  // Accept edits immediately, but finish each readback before the next write.
  session.feedback = (session.feedback || Promise.resolve()).then(async () => {
    if (session !== settingsSession) return;
    const Value = settingsWidgetValue(session.draft, key);
    try {
      const write = settingsWrite.then(() => {
        if (session === settingsSession) return ui.writeWidget(WidgetId, Value);
      });
      settingsWrite = write.catch(() => {});
      await write;
      if (session === settingsSession) await ui.verifyWidget(WidgetId, Value);
    } catch (error) {
      if (session === settingsSession && Value === settingsWidgetValue(session.draft, key)) return settingsFailure(session);
    }
  });
  return session.feedback;
}

/**
 * @param {object} event Settings action from the originating controller.
 * @returns {Promise<*>} Challenge, edit or save result. Ignore expired and non-owner edits.
 * @throws {Error} Prompt or save failure handled by the dispatching session.
 */
async function handleSettings(event) {
  if (savingSettings || workspace.transition) return;
  const id = event.WidgetId;
  if (id === 'dws_unlock') {
    const peripheral = settingsController(event);
    if (peripheral === undefined || (settingsSession && settingsSession.draft)) return;
    lockSettings();
    const session = { peripheral, challenge: settingsId() };
    settingsSession = session;
    renewSettings(session);
    return checkedResponse(xapi.Command.UserInterface.Message.TextInput.Display({
      Title: 'Unlock Advanced Settings', PeripheralId: event.PeripheralId,
      Text: 'Enter the Unlock PIN:', Placeholder: 'Enter the PIN set during installation.',
      InputType: 'PIN', FeedbackId: session.challenge
    })).catch(() => settingsFailure(session));
  }
  const session = currentSettings(event);
  if (!session || !session.draft) return;
  if (id === 'dws_adv_save') {
    savingSettings = true;
    try {
      const draft = Object.freeze({ ...session.draft });
      session.prompt = undefined;
      await session.ready;
      await session.feedback;
      if (currentSettings(event) !== session) return;
      const expected = {};
      for (const id of Object.keys(settingsWidgets)) expected[id] = settingsWidgetValue(draft, settingsWidgets[id]);
      try {
        await ui.verifyWidgets(expected);
      } catch (error) {
        return settingsFailure(session);
      }
      if (currentSettings(event) !== session) return;
      const locked = lockSettings();
      await saveConfiguration(draft);
      await locked;
    } finally {
      savingSettings = false;
    }
    return;
  }
  if (id === 'dws_adv_reinforce') {
    if (event.Type !== 'changed' || !['on', 'off'].includes(event.Value)) return;
    renewSettings(session);
    session.draft.REINFORCEMENT = event.Value === 'on' ? 'On' : 'Off';
    return updateSettingsWidget(session, id, 'REINFORCEMENT');
  }
  if (id === 'dws_adv_edit_automode') {
    renewSettings(session);
    session.prompt = settingsId();
    return checkedResponse(xapi.Command.UserInterface.Message.Prompt.Display({
      Title: 'Default Automation Mode',
      PeripheralId: event.PeripheralId,
      Text: 'Select your new default automation mode for combined state.',
      FeedbackId: session.prompt, 'Option.1': 'On', 'Option.2': 'Off'
    }));
  }
  const spinner = settingSpinners[id];
  if (!spinner || !['increment', 'decrement'].includes(event.Value)) return;
  const [key, min, max] = spinner;
  renewSettings(session);
  const value = Number(session.draft[key]) + (event.Value === 'increment' ? 1 : -1);
  session.draft[key] = Math.min(max, Math.max(min, value));
  return updateSettingsWidget(session, id, key);
}

/**
 * @param {object} event PIN response tied to the current controller and challenge.
 * @returns {Promise<*>|undefined} Populate the draft only after panel verification for this session.
 */
xapi.Event.UserInterface.Message.TextInput.Response.on(event => {
  const session = currentSettings(event);
  if (!session || !session.challenge || session.challenge !== event.FeedbackId) return;
  if (DWS.UNLOCK_PIN == null || !event.Text || event.Text !== String(DWS.UNLOCK_PIN)) return lockSettings();
  session.challenge = undefined;
  session.draft = {
    AUTOMODE_DEFAULT: DWS.AUTOMODE_DEFAULT, REINFORCEMENT: DWS.REINFORCEMENT,
    REINFORCEMENT_GAIN: audio.configuredReinforcementGain(), PRIMARY_DELAY: Number(DWS.PRIMARY_DELAY),
    MICS_HIGH_PRI: Number(DWS.MICS_HIGH_PRI), MICS_HIGH_NODE1: Number(DWS.MICS_HIGH_NODE1),
    MICS_HIGH_NODE2: DWS.MICS_HIGH_NODE2 === undefined ? 30 : Number(DWS.MICS_HIGH_NODE2)
  };
  renewSettings(session);
  session.ready = ui.saveAdvancedPanel(true)
    .then(() => showSettings(session))
    .catch(() => settingsFailure(session));
  return session.ready;
});

xapi.Event.UserInterface.Extensions.Event.PageClosed.on(event => {
  ui.roomControlsClosed(event);
  if (event.PageId === 'dws_adv_unlocked' && currentSettings(event)) return lockSettings();
});

async function setModeDefault(event) {
  const session = currentSettings(event);
  if (!session || !session.prompt || session.prompt !== event.FeedbackId) return;
  session.prompt = undefined;
  if (!['1', '2'].includes(event.OptionId)) return;
  renewSettings(session);
  session.draft.AUTOMODE_DEFAULT = event.OptionId === '1' ? 'On' : 'Off';
  return updateSettingsWidget(session, 'dws_adv_automode', 'AUTOMODE_DEFAULT');
}

const settingsWidgets = { dws_adv_automode: 'AUTOMODE_DEFAULT', dws_adv_reinforce: 'REINFORCEMENT' };
for (const id of Object.keys(settingSpinners)) settingsWidgets[id] = settingSpinners[id][0];

async function showSettings(session) {
  for (const id of Object.keys(settingsWidgets)) {
    if (session !== settingsSession) return;
    await updateSettingsWidget(session, id, settingsWidgets[id]);
  }
}

//===========================================//
//   SPLIT / COMBINE CONFIRMATION TRIGGERS   //
//===========================================//
xapi.Event.UserInterface.Message.Prompt.Cleared.on(workspace.clearPrompt);
xapi.Event.UserInterface.Message.Prompt.Response.on(async value => {
  if (workspace.transition) return workspace.respondToPrompt(value);
  const owner = settingsSession;
  return setModeDefault(value).catch(() => settingsFailure(owner));
})

//=================================//
//   SWITCH DETAILS VIA RESTCONF   //
//=================================//
/**
 * Schedule one switch report at a time until the Primary runtime stops.
 * @returns {Promise<void>} The next report is scheduled after this one settles.
 */
async function registerLinkLocal() {
  await linkLocalSwitch.registerLinkLocal();
  setTimeout(registerLinkLocal, 300000);
}

//==================================//
//   CONFIG MACRO SAVING FUNCTION   //
//==================================//
/**
 * @param {object} draft Frozen settings from the verified controller session.
 * @returns {Promise<void>} Apply only after persistence, reporting failures to the operator.
 */
function saveConfiguration(draft) {
  return audio.queueAudio(async () => {
    if (!(await storage.saveConfiguration(draft))) {
      return audio.audioFailure('Unable to save updated configuration.');
    }
    return audio.applySavedSettings(draft);
  });
}

/** Return read or write results only after rejecting explicit xAPI failures. */
async function checkedResponse(request) {
  const response = await request;
  if (response && response.status && response.status !== 'OK') throw new Error('Command rejected');
  return response;
}

async function verifyReadback(read, message = 'UI readback unconfirmed') {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
    try {
      if (await read()) return;
    } catch (error) {
      // Device status may still be refreshing. Repeat only the read.
    }
  }
  throw new Error(message);
}

//===================================================//
//            COMMAND SENDING FUNCTIONS              //
//===================================================//
// Keep credentials and raw xAPI errors out of operation results and logs.
function retryDelay(attempt) {
  return new Promise(resolve => setTimeout(resolve, 500 * attempt));
}

// RoomOS can return HTTP failures either as a response or as a command rejection.
async function httpRequest(method, request) {
  try {
    const response = await request();
    const status = Number(response && response.StatusCode) || 0;
    return { status, body: response && response.Body,
      ok: status >= 200 && status < 300 && (!response.status || response.status === 'OK') };
  } catch (error) {
    const data = error && error.data;
    const result = data && data['HttpClient' + method + 'Result'];
    const status = Number((result && result.StatusCode) || (data && data.StatusCode) || (error && error.StatusCode));
    return { ok: false, status: status || 0 };
  }
}

/**
 * @param {object} request Control bound to a Node, workspace revision and validity check.
 * @param {number} [readAttempts] Maximum attempts to read the original session.
 * @returns {Promise<object>} Delivery result or retirement after ownership changes.
 */
async function sendControl(request, readAttempts = 1) {
  const { node, message, revision, current } = request;
  const retired = () => workspace.transition || revision !== workspace.revision || !current(node);
  for (let attempt = 0; !request.session && attempt < readAttempts; attempt++) {
    if (attempt) await retryDelay(attempt);
    if (retired()) return { ok: false, node, retired: true };
    const { session } = await communication.readNodeStatus(node);
    if (session && /^\d{1,16}_\d{1,10}$/.test(session)) request.session = session;
  }
  if (retired()) return { ok: false, node, retired: true };
  if (!request.session) return { ok: false, node, reason: 'control session unavailable' };
  return communication.sendMessage(node, 'DWS4:Control:' + request.session + ':' + message);
}

/**
 * @param {string} message Standby or camera command.
 * @param {Function} current Test whether delivery still belongs to this session.
 * @param {number} readAttempts Maximum session reads.
 * @param {number[]} [nodes] Participating Nodes needing this update.
 * @returns {Promise<object[]>} Failed requests eligible for retry.
 */
async function sendToCombinedNodes(message, current, readAttempts, nodes = participatingNodes(workspace.state)) {
  if (workspace.transition) return [];
  const requests = nodes.map(node => ({ node, message, current, revision: workspace.revision }));
  const results = await Promise.all(requests.map(request => sendControl(request, readAttempts)));
  return requests.filter((request, index) => {
    const result = results[index];
    if (result.ok || result.retired) return false;
    console.error('DWS: ' + message + ' to Node ' + request.node + ' failed: ' + result.reason);
    return true;
  });
}

/** Owns a single attempt to resume the paused startup or call. */
let cameraResume;

/**
 * Hold the pause through the count read and subsequent source verification.
 * @returns {Promise<void>} Resume startup or the current call after verified input 1.
 */
async function resumeCamera() {
  const paused = cameraPause;
  const generation = callGeneration;
  if (!paused || (cameraResume && cameraResume.generation === generation)) return;
  const owner = { generation };
  cameraResume = owner;
  const current = () => owner === cameraResume && generation === callGeneration && paused === cameraPause;
  try {
    if (paused === 'startup') return await startVerifiedWorkspace();
    let count;
    await verifyReadback(async () => {
      if (!current()) return true;
      count = await xapi.Status.SystemUnit.State.NumberOfActiveCalls.get();
      return /^\d+$/.test(String(count));
    }, 'Active call count unavailable');
    if (current()) {
      cameraResume = undefined;
      return await handleCallStatus(count);
    }
  } catch (error) {
    if (current()) await camera.cameraWarning();
  } finally {
    if (cameraResume === owner) cameraResume = undefined;
  }
}

/** @returns {void} Subscribe to call and sharing changes once for this runtime. */
function startCallListener() {
  if (callListenerRegistered) return;
  xapi.Status.SystemUnit.State.NumberOfActiveCalls.on(handleCallStatus);
  xapi.Status.Conference.Presentation.on(workspace.noteActivity);
  callListenerRegistered = true;
}

let callListenerRegistered = false;
let startingWorkspace = false;
let startupCalls;
let startupHangup = false;
let preserveCallRouting = false;
let callGeneration = 0;
/** Positive call events retire cleanup before asynchronous call setup begins. */
let callStartRevision = 0;
let endingCall = false;
let callActive = false;
/** Remaining startup actions for the active call, discarded on hangup. */
let callSetup;
let callWork = Promise.resolve();
let pendingCalls = 0;

/**
 * @param {number} generation Call identity.
 * @returns {boolean} A paused Combined call still owns controls until hangup or a transition.
 */
function ownsCombinedCall(generation) {
  return generation === callGeneration && callActive && !endingCall && !workspace.transition &&
    participatingNodes(workspace.state).length > 0;
}

/** Only verified calls may apply controls and run automation. */
function currentCall(generation) {
  return !cameraPause && ownsCombinedCall(generation);
}

/**
 * Invalidate stale cleanup synchronously and enqueue work for the current call generation.
 * @param {string|number} event
 * @param {boolean} [startupCleanup]
 * @returns {Promise<void|boolean>|undefined} Pending isolation or ordered call work, or no action for a deferred event.
 */
function handleCallStatus(event, startupCleanup = false) {
  // Retire cleanup immediately, before camera and Remote Access reads.
  if (/^\d+$/.test(String(event)) && Number(event) > 0) callStartRevision++;
  if (startingWorkspace) {
    if (String(event) === '0') startupHangup = true;
    startupCalls = event;
    if (cameraPause === 'startup' && Number(event) > 0) return resumeCamera();
    return;
  }
  if (workspace.transition) return workspace.deferCall(event);
  if (!/^\d+$/.test(String(event))) return;
  if (Number(event) === 0) {
    cameraPause = undefined;
    cameraResume = undefined;
    callSetup = undefined;
    callGeneration++;
    camera.resetCameraHistory();
    endingCall = true;
  }
  const generation = callGeneration;
  const start = callStartRevision;
  pendingCalls++;
  callWork = callWork.then(() => applyCallStatus(Number(event), generation, startupCleanup, start)).catch(() => {
    console.error('DWS: Could not complete call setup or cleanup.');
  }).then(() => { pendingCalls--; });
  return callWork;
}

/**
 * @param {number} generation Call owning the status check.
 * @returns {Promise<boolean>} False on interruption, active sessions or uncertain status.
 * @roomosxapi https://roomos.cisco.com/xapi/Status.RemoteAccess/
 */
async function remoteAccessClear(generation) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await retryDelay(attempt - 1);
    if (generation !== callGeneration || workspace.transition) return false;
    try {
      let status = await xapi.Status.RemoteAccess.get();
      if (typeof status === 'string') status = status.trim() ? JSON.parse(status) : {};
      if (!status || typeof status !== 'object' || Array.isArray(status) ||
          (status.status !== undefined && status.status !== 'OK')) continue;
      if (status.Session === undefined) return true;
      const sessions = [].concat(status.Session);
      if (sessions.some(session => session && session.State === 'Active')) return false;
      const inactive = ['PreAccessRequested', 'AccessRequested', 'Ended', 'Rejected'];
      if (sessions.every(session => session && inactive.includes(session.State))) return true;
    } catch (error) {
      // A transient read failure may be the only call-start notification.
    }
  }
  console.warn('DWS: Could not verify Remote Access sessions.');
  return false;
}

/**
 * Serialize call setup and cleanup, ignoring events superseded by hangup or workspace recovery.
 * @param {number} count Active calls.
 * @param {number} generation Call generation at notification.
 * @param {boolean} startupCleanup Whether a startup hangup needs cleanup.
 * @param {number} start Call start revision at notification.
 * @returns {Promise<void>} Complete or pause setup or cleanup for the current generation.
 * @throws {Error} Required device operation or control visibility failed.
 */
async function applyCallStatus(count, generation, startupCleanup, start) {
  if (count > 0 && (generation !== callGeneration || workspace.transition)) return;
  if (count > 0 && callActive) {
    if (callSetup) return continueCallSetup(callSetup);
    return;
  }
  const combined = participatingNodes(workspace.state).length > 0;
  if (!count) preserveCallRouting = false;
  if (!count && !startupCleanup && !callActive && audio.microphonesRestored()) return;
  if (count > 0) {
    const verified = await camera.checkCallCamera(generation, 'call');
    if (!verified || generation !== callGeneration || workspace.transition) return;
    cameraPause = undefined;
    // Remote Access controls call automation. Isolation must run even when
    // the session inventory is unreadable or contains an active session.
    const clear = await remoteAccessClear(generation);
    if (generation !== callGeneration || workspace.transition) return;
    // The earlier source observation can expire during any session read.
    if (!(await camera.checkCallCamera(generation, 'call')) || !clear ||
        generation !== callGeneration || workspace.transition) return;
  }
  callActive = count > 0;
  if (callActive) endingCall = false;
  if (combined) camera.resetCallCamera();
  if (callActive) return startCallSetup(generation, combined);
  if (combined) return endCombinedCall(start);
  await camera.checkCallCamera(generation);
  await ui.updatePanel({ PanelId: 'dws_controls', Location: 'ControlPanel' });
}

/**
 * @param {object} selection Mode, origin and presenter revision at the time of the tap.
 * @returns {boolean} Whether this call will apply the choice after setup finishes.
 */
function deferSelection(selection) {
  if (!callSetup || !ownsCombinedCall(callSetup.generation)) return false;
  callSetup.selection = selection;
  return true;
}

/**
 * Build one ordered setup for this call, including Split panel visibility.
 * @param {number} generation Call identity invalidated on hangup.
 * @param {boolean} combined Whether to install the Combined controls.
 * @returns {Promise<void>} Resolves on completion, camera pause or cancellation.
 */
function startCallSetup(generation, combined) {
  const steps = [];
  const pendingPairs = new Map();
  /**
   * A rejected action retains its own attempt count through camera pauses.
   * @param {string} label Failure context.
   * @param {Function} run Asynchronous setup step.
   * @param {Function} [exhausted] Cleanup after three failures.
   * @returns {void}
   */
  function add(label, run, exhausted) {
    steps.push({ label, run, exhausted, failures: 0 });
  }
  if (combined) {
    camera.beginTrackingCall();
    callSuffix = '_c' + Date.now().toString(36) + '_' + generation;
    add('presenter discovery', () => camera.refreshPresenter(true));
    add('microphone routing', () => audio.initializeCallAudio(generation, preserveCallRouting));
    add('microphone monitoring', () => audio.initializeCallMonitoring(generation));
    ui.prepareCallPanels(pendingPairs);
    add('in-call controls', () => ui.callPanels(() => currentCall(generation), pendingPairs,
      camera.isAutomatic()), () => ui.removeUnverifiedPanels(pendingPairs));
  }
  add('Room Controls visibility', () => ui.updatePanel({ PanelId: 'dws_controls', Location: 'Hidden' }));
  if (combined) {
    if (DWS.OS_MODE === 'RoomOS') {
      add('banner removal', () => checkedResponse(xapi.Command.Video.Graphics.Clear({ Target: 'LocalOutput' })));
    }
    add('camera tracking', camera.applyCallTracking);
  }
  callSetup = { generation, steps, pendingPairs };
  return continueCallSetup(callSetup);
}

/**
 * Resume at the first unfinished action. Verify isolation after every asynchronous step.
 * @param {object} setup
 * @returns {Promise<void>} Finish this call or stop at a camera pause or ownership change.
 */
async function continueCallSetup(setup) {
  const current = () => setup === callSetup && setup.generation === callGeneration && callActive && !workspace.transition;
  while (current()) {
    if (!(await camera.checkCallCamera(setup.generation, 'setup')) || !current()) return;
    cameraPause = undefined;
    if (!setup.steps.length) {
      callSetup = undefined;
      if (setup.selection) return camera.applyCameraSelection(setup.selection);
      return;
    }
    const step = setup.steps[0];
    try {
      await step.run();
    } catch (error) {
      if (!current()) return;
      step.failures++;
      if (step.failures < 3) {
        await retryDelay(step.failures);
        continue;
      }
      if (step.exhausted) await step.exhausted();
      if (!current()) return;
      console.error('DWS: Failed to complete ' + step.label + ' after three attempts.');
      await xapi.Command.UserInterface.Message.Alert.Display({
        Title: 'Room Controls', Text: 'Could not restore ' + step.label + '.', Duration: 15
      }).catch(() => console.warn('DWS: Could not display Room Controls alert.'));
      // This call has exhausted the action. Leave missing controls for the
      // next call and allow independently verified setup work to proceed.
    }
    setup.steps.shift();
  }
}

/**
 * @param {number} start Call start revision captured at hangup.
 * @returns {Promise<void>} Retire scoped controls before restoring the workspace.
 * @throws {Error} Remaining tracking or banner restoration failed.
 */
async function endCombinedCall(start) {
  await audio.stopCallAudio();
  if (start === callStartRevision) await camera.endTrackingCall();
  await ui.createPanels('HideCall');
  callSuffix = '';
  await ui.createPanels('Combined', workspace.state);
  await ui.updatePanel({ PanelId: 'dws_controls', Location: 'ControlPanel' })
    .catch(() => console.warn('DWS: Could not restore Room Controls after the call.'));
  try {
    await camera.selectPrimaryCamera();
  } catch (error) {
    console.warn('DWS: Checking camera after hangup.');
  }
  await camera.checkCallCamera(callGeneration);
  await camera.stopPresenterTracking();
  if (DWS.OS_MODE === 'RoomOS' && DWS.COMBINED_BANNER) {
    await workspace.displayCombinedBanner();
  }
}

/** An unavailable alert must not prevent listener registration. */
async function startupAlert(Title, Text) {
  try {
    await checkedResponse(xapi.Command.UserInterface.Message.Alert.Display({ Duration: '60', Title, Text }));
  } catch (error) {
    console.warn('DWS: Could not display startup message.');
  }
}

/** Treat unreadable uptime like a recent codec reboot. */
async function needsStartupDelay() {
  try {
    const uptime = await xapi.Status.SystemUnit.Uptime.get();
    if ((typeof uptime === 'number' || typeof uptime === 'string') && /^\d+$/.test(String(uptime)) &&
        Number.isSafeInteger(Number(uptime))) {
      if (Number(uptime) >= 100) return false;
      console.log("DWS: Reboot detected. Initializing Divisible Workspace Blueprint with 60 second delay.")
      return true;
    }
  } catch (error) {
    // Startup remains scheduled even when status is unavailable.
  }
  console.warn('DWS: Could not verify uptime. Using the reboot delay.');
  return true;
}

// START THE MACRO WITH 60 SECOND DELAY ON REBOOTS
if (await needsStartupDelay()) {
  setTimeout(startPrimary, 60000);
  await startupAlert("Initializing Divisible Workspace", "Please wait while this process completes.");
} else {
  console.log("DWS: Initializing Divisible Workspace Blueprint.")
  startPrimary();
}

function startPrimary() {
  return init().catch(() => console.error('DWS: Primary initialization failed.'));
}
