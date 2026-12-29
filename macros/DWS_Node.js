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
import { createNavigator } from './DWS_Navigator';
import DWS_SEC from './DWS_State';

const navigatorManager = createNavigator(xapi, DWS_SEC);

//======================//
//  REQUIRED VARIABLES  //
//======================//

let WEB_ID;
let CUR_STATE = DWS_SEC.STATE;

// Separate hidden widgets keep the control session independent of transition receipts.
const NAV_WIDGET = 'dws_nav_status';
const STATUS_WIDGET = 'dws_transition_status';
const CONTROL_WIDGET = 'dws_control_session';
let controlSession;
let sessionWork = Promise.resolve();
let lastStandby = 0;
// Only a current Primary command can authorize sleep in a Combined session.
let primaryStandby = 'Awake';
let standbyWork = Promise.resolve();
const SINGLE_SCREEN = DWS_SEC.SCREENS === 'Single Screen';
const DUAL_SCREEN = DWS_SEC.SCREENS === 'Dual Screen';
let startup;
let initialized = false;
let pending;
let splitSettings = DWS_SEC.SPLIT_SETTINGS;
let lastOperation = DWS_SEC.LAST_OPERATION;
const presentationInputs = SINGLE_SCREEN ? [3, 4] : [4];
let viewWork;

let waitingForIdle = false;
let applying = false;
let failed = false;
let panelTimer;
const SPLIT_NOTICE_TIMEOUT = 180000;
const SPLIT_IDLE_REFRESH = 30000;
/** @type {{token: string, feedbackId: string, timer?: number, expires?: number, display?: Promise<void>,
 *   nextReset?: number, autoHalfwake?: boolean, autoStandby?: boolean}|undefined} */
let splitNotice;
let nonce = Math.floor(Math.random() * 1000000000);

async function checked(command) {
  const result = await command;
  if (result && result.status && result.status !== 'OK') throw new Error('Node command rejected');
}

let trackingWork = Promise.resolve();
let trackingRequest;
let lastTracking;

/** Serialize overlapping offers so an older write cannot replace a newer session. */
function openControlSession(session) {
  const work = sessionWork.then(async () => {
    await publishWithRetry(CONTROL_WIDGET, session);
    controlSession = session;
    lastStandby = 0;
    primaryStandby = 'Awake';
    lastTracking = undefined;
  });
  sessionWork = work.catch(() => {});
  return work;
}

/** Reject repeats and obsolete messages using only the Primary's ordering. */
function receiveStandby(message) {
  const match = /^Standby:([1-9]\d{0,15}):(Halfwake|Standby|Awake)$/.exec(message);
  if (!match) return;
  const sequence = Number(match[1]);
  if (!Number.isSafeInteger(sequence) || sequence <= lastStandby) return;
  lastStandby = sequence;
  primaryStandby = match[2];
  return queueStandby(sequence);
}

/** Apply Primary commands and local corrections through the same Split drain.
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Standby.Deactivate/
 */
function queueStandby(sequence) {
  // Issued commands must finish in order. A newer event or Split retires waiting work.
  standbyWork = standbyWork.then(async () => {
    if (sequence !== lastStandby || applying || failed || CUR_STATE !== 'Combined') return;
    const standby = xapi.Command.Standby;
    if (primaryStandby === 'Halfwake') await checked(standby.Halfwake());
    else if (primaryStandby === 'Standby') await checked(standby.Activate());
    else await checked(standby.Deactivate());
  }).catch(() => console.error('DWS: Could not apply Node standby state.'));
  return standbyWork;
}

/** Automatic standby is disabled, but RoomOS still accepts manual sleep requests. */
function guardStandby(state) {
  if (splitNotice && splitNotice.timer !== undefined) {
    if (['Halfwake', 'EnteringStandby', 'Standby'].includes(state)) return keepSplitAwake(splitNotice, true);
    return;
  }
  if (!initialized || applying || failed || CUR_STATE !== 'Combined' || primaryStandby === 'Standby') return;
  if (state === 'EnteringStandby' || state === 'Standby' || (state === 'Halfwake' && primaryStandby === 'Awake')) {
    return queueStandby(lastStandby);
  }
}

/** Cover a Node already asleep on Combine, restart or an interrupted Split.
 * @roomosxapi https://roomos.cisco.com/xapi/Status.Standby.State/
 */
async function checkStandby() {
  if ((CUR_STATE !== 'Combined' && !splitNotice) || failed) return;
  const notice = splitNotice;
  const session = controlSession;
  const sequence = lastStandby;
  try {
    const state = await xapi.Status.Standby.State.get();
    if (notice === splitNotice && session === controlSession && sequence === lastStandby) await guardStandby(state);
  } catch (error) {
    console.warn('DWS: Could not check Node standby state.');
  }
}

// Only compare Primary-issued numbers. A closed call accepts no more selections.
function receiveTracking(message) {
  const match = /^Track:([1-9]\d{0,15}):([1-9]\d{0,9}):(Closeup|Group|EndCall)$/.exec(message);
  if (!match) return;
  const call = Number(match[1]);
  const sequence = Number(match[2]);
  if (!Number.isSafeInteger(call)) return;
  if (lastTracking && (call < lastTracking.call ||
      (call === lastTracking.call && (lastTracking.closed || sequence <= lastTracking.sequence)))) return;
  lastTracking = { call, sequence, closed: match[3] === 'EndCall' };
  if (!lastTracking.closed) return setTracking(match[3] === 'Closeup' ? 'Closeup' : 'BestOverview');
  console.debug('DWS: Disabling Background Mode');
  return setTracking(undefined);
}

function cancelTracking() {
  if (trackingRequest) clearTimeout(trackingRequest.timer);
  trackingRequest = undefined;
}

// Message.Send can succeed before the local tracking commands have finished.
// Retry only the unfinished step while this selection still owns the camera.
function setTracking(behavior) {
  cancelTracking();
  const request = {};
  trackingRequest = request;
  const current = () => trackingRequest === request && !applying && !failed && CUR_STATE === 'Combined';
  const tracking = xapi.Command.Cameras.SpeakerTrack;
  let selected = false;
  // A timer can be cancelled, but an issued xAPI command has to finish first.
  function enqueue(attempt) {
    trackingWork = trackingWork.then(() => apply(attempt));
    return trackingWork;
  }
  async function apply(attempt) {
    if (!current()) return;
    try {
      if (!behavior) {
        await checked(tracking.BackgroundMode.Deactivate());
      } else if (!selected) {
        await checked(tracking.Set({ Behavior: behavior }));
        selected = true;
      }
      if (behavior && current()) await checked(tracking.BackgroundMode.Activate());
    } catch (error) {
      if (!current()) return;
      if (attempt < 3) {
        request.timer = setTimeout(() => enqueue(attempt + 1), attempt * 500);
        return;
      }
      console.error('DWS: Could not apply Node tracking after retries.');
    }
    if (current()) trackingRequest = undefined;
  }
  return enqueue(1);
}

async function publish(value, WidgetId = STATUS_WIDGET) {
  await checked(xapi.Command.UserInterface.Extensions.Widget.SetValue({ WidgetId, Value: value }));
}

/** Repeating the same publication does not replay device configuration. */
async function publishWithRetry(widget, value) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await publish(value, widget);
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

/** Report a static setting label only. Never include device responses or saved values. */
function recoveryReadFailure(setting) {
  console.error('DWS: Node recovery could not verify ' + setting + ' while idle.');
  throw new Error('Recovery setting unavailable');
}

/**
 * Wait for idle before a recovery write or read. Discard reads interrupted by activity.
 * @param {Function} [read] Optional live setting read.
 * @param {string} [setting] Static diagnostic label when reading.
 * @returns {Promise<*>} The verified live setting, or undefined for an idle check.
 */
async function waitForIdleRecovery(read, setting) {
  waitingForIdle = true;
  try {
    for (;;) {
      if (await localActivity() === 'idle') {
        if (!read) return;
        let value, rejected = false;
        try {
          value = await read();
        } catch (error) {
          rejected = true;
        }
        // A call can interrupt the read itself. Retry after confirmed idle,
        // but never overwrite a setting that is unreadable while idle.
        if (await localActivity() === 'idle') {
          if (rejected) recoveryReadFailure(setting);
          return value;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  } finally {
    waitingForIdle = false;
  }
}

/** Build a checked writer that waits for idle before each restart recovery command. */
function configurationWriter(recovering) {
  return async command => {
    if (recovering) await waitForIdleRecovery();
    await checked(command());
  };
}

async function initializeNode() {
  if (!['RoomOS', 'MTR'].includes(DWS_SEC.OS_MODE) || (!SINGLE_SCREEN && !DUAL_SCREEN) || (CUR_STATE !== 'Split' && CUR_STATE !== 'Combined')) {
    throw new Error('Invalid Node configuration');
  }
  if ((CUR_STATE === 'Combined' || splitSettings !== undefined) && !validSettings(splitSettings)) {
    throw new Error('Invalid saved Split settings');
  }
  const captured = DWS_SEC.CAPTURED_OPERATION;
  if (captured !== undefined && (!validToken(captured) || !captured.startsWith('Combine:') ||
      CUR_STATE !== 'Split' || !splitSettings)) throw new Error('Invalid captured settings');
  const aborted = DWS_SEC.BUSY_OPERATION;
  if (aborted !== undefined && (!validToken(aborted) || !aborted.startsWith('Combine:') ||
      CUR_STATE !== 'Split' || splitSettings !== undefined)) throw new Error('Invalid Busy checkpoint');
  const panel = '<Extensions><Version>1.11</Version><Panel><PanelId>dws_transition</PanelId>' +
    '<Location>Hidden</Location><Name>Workspace Status</Name><Page><Name>Workspace Status</Name>' +
    '<Row><Widget><WidgetId>' + STATUS_WIDGET + '</WidgetId><Type>Text</Type><Name>Workspace Status</Name>' +
    '</Widget></Row><Row><Widget><WidgetId>' + CONTROL_WIDGET + '</WidgetId><Type>Text</Type>' +
    '<Name>Control Session</Name></Widget></Row>' +
    (navigatorManager.enabled ? '<Row><Widget><WidgetId>' + NAV_WIDGET +
      '</WidgetId><Type>Text</Type><Name>Navigator Status</Name></Widget></Row>' : '') +
    '</Page></Panel></Extensions>';
  await checked(xapi.Command.UserInterface.Extensions.Panel.Save({ PanelId: 'dws_transition' }, panel));
  await publish('DWS4:Starting');
  if (navigatorManager.enabled) await publish('DWS4:Starting', NAV_WIDGET);
  if (captured) {
    // The last durable record proves overrides were never authorized. Keep
    // the failed receipt available on every restart without touching live settings.
    failed = true;
    await publish('DWS4:Failed:' + captured);
    return false;
  }
  const write = configurationWriter(splitSettings || aborted);
  await write(() => xapi.Config.Cameras.SpeakerTrack.DefaultBehavior.set('Closeup'));
  await write(() => xapi.Command.Cameras.SpeakerTrack.Set({ Behavior: 'Closeup' }));
  for (let id = 1; id <= (DUAL_SCREEN ? 3 : 2); id++) {
    const input = xapi.Config.Video.Input.Connector[id];
    const label = id === 2 ? 'First Screen from Primary' : 'Second Screen from Primary';
    await write(() => input.Name.set(id === 1 ? 'Audience Camera' :
      (DWS_SEC.OS_MODE === 'RoomOS' ? label : 'Disabled: Input Reserved')));
    if (id > 1 && DWS_SEC.OS_MODE !== 'RoomOS') await write(() => input.InputSourceType.set('camera'));
    await write(() => input.Visibility.set('Never'));
    await write(() => input.CameraControl.Mode.set(id === 1 ? 'On' : 'Off'));
    if (id > 1) await write(() => input.PresentationSelection.set('Manual'));
  }
  await setSecondaryConfig(CUR_STATE, CUR_STATE === 'Split' && !!splitSettings, write);
  // A Split checkpoint with settings means a previous Combine was interrupted.
  if (CUR_STATE === 'Split' && splitSettings) {
    await waitForIdleRecovery();
    if (!(await setSecondaryState('Split', lastOperation)).ok) throw new Error('Could not clear recovered settings');
    splitSettings = undefined;
  }
  if (CUR_STATE === 'Combined') {
    await openControlSession(Date.now() + '_' + (++nonce));
    console.log('DWS: Combined State detected. Re-applying combined configuration.');
  } else {
    console.log('DWS: Split State detected. Re-applying standard configuration.');
    startPanelMonitor();
  }
  // A restart can follow a successful save but precede delivery of its receipt.
  const last = DWS_SEC.LAST_OPERATION;
  const action = CUR_STATE === 'Combined' ? 'Combine' : 'Split';
  if (aborted) {
    await publish('DWS4:Busy:' + aborted);
  } else if (typeof last === 'string' && last.startsWith(action + ':') && validToken(last)) {
    await publish('DWS4:Applied:' + last);
  } else {
    await publish('DWS4:Idle:' + CUR_STATE);
  }
  initialized = true;
  await checkStandby();
  return true;
}

function validToken(token) {
  return /^(Combine|Split):\d{1,16}_\d{1,10}_\d{1,10}_[12]:\d{1,16}_\d{1,10}$/.test(token);
}

// Both standalone macros use this contract. Only complete, idle evidence authorizes writes.
function activityState(calls, presentation) {
  if (!['number', 'string'].includes(typeof calls) || !/^\d+$/.test(String(calls)) ||
      !presentation || typeof presentation.Mode !== 'string' || !presentation.Mode.trim()) return 'unknown';
  const local = presentation.LocalInstance === undefined ? [] : [].concat(presentation.LocalInstance);
  if (local.some(item => !item || typeof item.SendingMode !== 'string' || !item.SendingMode.trim())) return 'unknown';
  return Number(calls) || presentation.Mode !== 'Off' || local.some(item => item.SendingMode !== 'Off') ? 'busy' : 'idle';
}

async function localActivity() {
  try {
    const [calls, presentation] = await Promise.all([
      xapi.Status.SystemUnit.State.NumberOfActiveCalls.get(),
      xapi.Status.Conference.Presentation.get()
    ]);
    return activityState(calls, presentation);
  } catch (error) {
    return 'unknown';
  }
}

async function nodeIsBusy() {
  const activity = await localActivity();
  if (activity === 'unknown') throw new Error('Node activity unavailable');
  return activity === 'busy';
}

/**
 * @param {object} notice Split notice owned by the accepted Apply.
 * @returns {Promise<void>} Keep UI failures independent of routing and the Node receipt.
 * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Display/
 */
async function showSplitNotice(notice) {
  try {
    await checked(xapi.Command.UserInterface.Message.Prompt.Display({
      Target: 'OSD', FeedbackId: notice.feedbackId, Duration: 0,
      Title: 'Splitting Rooms', Text: 'Operation in Progress',
      'Option.1': 'Please wait while this process completes.'
    }));
  } catch (error) {
    console.warn('DWS: Could not display the Node Split notice.');
  }
}

/**
 * Keep the restored idle timers from expiring while the Primary still owns Split.
 * Use the configured delays so retiring the notice requires no configuration write.
 * @param {object} notice Owner of the local Split display.
 * @param {boolean} wake Correct a reported sleep state immediately.
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Standby.ResetHalfwakeTimer/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Standby.ResetTimer/
 */
function keepSplitAwake(notice, wake) {
  standbyWork = standbyWork.then(async () => {
    if (notice !== splitNotice) return;
    const standby = xapi.Command.Standby;
    if (wake) return checked(standby.Deactivate());
    if (notice.autoHalfwake) await checked(standby.ResetHalfwakeTimer());
    if (notice === splitNotice && notice.autoStandby) await checked(standby.ResetTimer());
  }).catch(() => console.warn('DWS: Could not keep the Node awake during Split.'));
  return standbyWork;
}

/**
 * Restore the same prompt after output changes, Navigator pairing or a response.
 * @param {object} notice Current Split Apply. Ignore stale ticks and overlapping writes.
 */
function refreshSplitNotice(notice) {
  if (notice !== splitNotice) return;
  if (Date.now() >= notice.expires) return clearSplitNotice();
  if (notice.nextReset !== undefined && Date.now() >= notice.nextReset) {
    notice.nextReset = Date.now() + SPLIT_IDLE_REFRESH;
    keepSplitAwake(notice, false);
  }
  if (notice.display) return;
  notice.display = showSplitNotice(notice).then(() => { notice.display = undefined; });
  return notice.display;
}

/** The Primary renews this deadline even if restoration pauses for Check Again. */
function startSplitNotice(notice) {
  notice.expires = Date.now() + SPLIT_NOTICE_TIMEOUT;
  notice.timer = setInterval(() => refreshSplitNotice(notice), 2000);
  refreshSplitNotice(notice);
}

/**
 * @returns {Promise<void>} Retire the notice before draining its display. Never clear another prompt.
 * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Clear/
 */
async function clearSplitNotice() {
  const notice = splitNotice;
  splitNotice = undefined;
  if (!notice || notice.timer === undefined) return;
  clearInterval(notice.timer);
  if (notice.display) await notice.display;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 500));
    try {
      await checked(xapi.Command.UserInterface.Message.Prompt.Clear({ Target: 'OSD', FeedbackId: notice.feedbackId }));
      return;
    } catch (error) {
      // A persistent prompt needs explicit cleanup even if the first clear failed.
    }
  }
  console.warn('DWS: Could not clear the Node Split notice.');
}

// A live Combine challenge can authorize one batch on this Node's switch ports.
async function handleBoot(message, offer) {
  const prefix = 'DWS4:Boot:' + offer.token + ':';
  if (!navigatorManager.enabled || CUR_STATE !== 'Split' || offer.state !== 'Combined' ||
      offer.consumed || !message.startsWith(prefix)) return;
  offer.working = true;
  offer.consumed = true;
  const current = () => pending === offer && Date.now() < offer.expires && !failed && !applying;
  try {
    await panelWork;
    const selection = message.slice(prefix.length).split(',');
    const ok = await navigatorManager.boot(selection, String(DWS_SEC.BOOT_PORTS).split(',').map(Number),
      async () => !(await nodeIsBusy()) && current());
    offer.blocked = !ok || !current();
    await publishWithRetry(NAV_WIDGET, 'DWS4:' + (offer.blocked ? 'Blocked:' : 'Booted:') + offer.token);
  } finally {
    offer.working = false;
  }
}

async function handleTransition(message) {
  if (waitingForIdle || !(await startup) || applying || failed || (pending && pending.working)) return;
  const prepare = message.match(/^DWS4:Prepare:(Combine|Split):(\d{1,16}_\d{1,10}_\d{1,10}_[12])$/);
  if (prepare) {
    const action = prepare[1];
    if ((action === 'Combine') !== (CUR_STATE === 'Split')) return;
    const key = action + ':' + prepare[2];
    // Only compare Primary-issued IDs during the lifetime of the current offer.
    // The codecs' clocks do not need to agree.
    const [time, sequence] = prepare[2].split('_').map(Number);
    if (pending && Date.now() < pending.expires &&
        (time < pending.time || (time === pending.time && sequence <= pending.sequence))) return;
    // A fresh, single-use Node challenge prevents a delayed Apply (or a replayed
    // Prepare/Apply pair) from authorizing a different workspace change.
    const challenge = Date.now() + '_' + (++nonce);
    const token = key + ':' + challenge;
    pending = { time, sequence, token, expires: Date.now() + 90000, state: action === 'Combine' ? 'Combined' : 'Split' };
    const offer = pending;
    if (action === 'Combine') {
      // Validate readiness. The values may change before Apply.
      await readSplitSettings();
      if (pending !== offer || Date.now() >= offer.expires) return;
      await openControlSession(challenge);
      if (pending !== offer || Date.now() >= offer.expires) return;
    }
    if (navigatorManager.enabled) {
      await publish('DWS4:Panels:' + token + ':' + navigatorManager.assignment(), NAV_WIDGET);
      if (pending !== offer || Date.now() >= offer.expires) return;
    }
    offer.ready = true;
    await publish('DWS4:Ready:' + token);
    return;
  }
  if (!pending || !pending.ready || Date.now() >= pending.expires) return;
  if (message !== 'DWS4:Apply:' + pending.token) return handleBoot(message, pending);
  if (pending.blocked) return;
  const { state, token } = pending;
  pending = undefined;
  applying = true;
  if (state === 'Split') {
    splitNotice = { token, feedbackId: 'dws_node_split_' + token.split(':')[1] };
  } else if (splitNotice) {
    clearSplitNotice();
  }
  cancelTracking();
  let busy = false;
  panelMonitor = undefined;
  clearTimeout(panelTimer);
  try {
    await trackingWork;
    await standbyWork;
    await panelWork;
    if (viewWork) await viewWork;
    busy = await nodeIsBusy();
    if (busy) return;
    if (state === 'Combined') {
      const settings = await readSplitSettings();
      // A captured snapshot is not yet authorized for restoration.
      if (!(await setSecondaryState('Split', lastOperation, settings, { captured: token })).ok) {
        console.error('DWS: Failed to save Combined workspace settings.');
        throw new Error('Could not save Split settings');
      }
      splitSettings = settings;
    }
    // Recheck before routing, including after saving the Combined snapshot.
    busy = await nodeIsBusy();
    if (!busy && state === 'Combined') {
      // From this checkpoint onward a restart must assume overrides may have run.
      if (!(await setSecondaryState('Split', lastOperation, splitSettings)).ok) {
        throw new Error('Could not authorize Combined overrides');
      }
      busy = await nodeIsBusy();
    }
    if (busy) {
      if (state === 'Combined') {
        // No overrides ran. Discard the snapshot without touching the live room.
        if (!(await setSecondaryState('Split', lastOperation, undefined, { busy: token })).ok) {
          throw new Error('Could not persist Busy checkpoint');
        }
        splitSettings = undefined;
      }
      return;
    }
    await setSecondaryConfig(state);
    if (!(await setSecondaryState(state, token, state === 'Combined' ? splitSettings : undefined)).ok) {
      console.error('DWS: Failed to save ' + state + ' state. Check the Node before restarting.');
      throw new Error('State save failed');
    }
    CUR_STATE = state;
    lastOperation = token;
    if (state === 'Split') {
      controlSession = undefined;
      splitSettings = undefined;
      startPanelMonitor();
    }
  } catch (error) {
    failed = true;
    console.error('DWS: Node configuration incomplete. Check local routing and saved state.');
  } finally {
    try {
      if (state === 'Split' && (busy || failed)) clearSplitNotice();
      const receipt = 'DWS4:' + (failed ? 'Failed:' : busy ? 'Busy:' : 'Applied:') + token;
      await publishWithRetry(STATUS_WIDGET, receipt);
    } finally {
      applying = false;
      await checkStandby();
    }
  }
}

// A fresh inventory covers early arrivals and missed pairing events. Keep one
// read in flight and retire the whole monitor before applying a newer command.
let panelMonitor;
let panelWork = Promise.resolve();

function startPanelMonitor() {
  const panels = [{ id: DWS_SEC.NAV_CONTROL, controller: true }];
  if (DWS_SEC.OS_MODE === 'RoomOS' && DWS_SEC.NAV_SCHEDULER) {
    panels.push({ id: DWS_SEC.NAV_SCHEDULER, controller: false });
  }
  panelMonitor = { panels, until: Date.now() + 270000 };
  refreshPanels();
}

function refreshPanels() {
  const monitor = panelMonitor;
  if (!monitor) return;
  if (monitor.busy) {
    monitor.dirty = true;
    return;
  }
  monitor.dirty = false;
  monitor.busy = true;
  clearTimeout(panelTimer);
  panelWork = verifyPanels(monitor).catch(() => {
    console.warn('DWS: Could not verify local Room Navigators.');
    return false;
  }).then(ready => {
    if (monitor !== panelMonitor) return;
    monitor.busy = false;
    if (monitor.dirty) return refreshPanels();
    if (ready) return;
    // After the longest Primary wait, keep checking locally for a
    // late Navigator even if RoomOS misses its connection event.
    const delay = Date.now() < monitor.until ? 3000 : 30000;
    panelTimer = setTimeout(() => {
      if (monitor === panelMonitor) return refreshPanels();
    }, delay);
  });
  return panelWork;
}

async function verifyPanels(monitor) {
  const devices = await xapi.Status.Peripherals.ConnectedDevice.get();
  if (monitor !== panelMonitor || !Array.isArray(devices)) return false;
  let ready = true;
  for (const panel of monitor.panels) {
    if (monitor !== panelMonitor) return false;
    const matches = devices.filter(device => panel.id && device.ID === panel.id &&
      device.Status === 'Connected' && (device.Type === 'TouchPanel' || device.Type === 'RoomScheduler'));
    if (matches.length !== 1) {
      panel.attempts = 0;
      panel.nextAttempt = 0;
      ready = false;
      continue;
    }
    const device = matches[0];
    const serial = panel.controller ? DWS_SEC.NAV_CONTROL_SERIAL : DWS_SEC.NAV_SCHEDULER_SERIAL;
    if (navigatorManager.enabled && (!serial || device.SerialNumber !== serial)) {
      ready = false;
      continue;
    }
    const correct = panel.controller ? device.Type === 'TouchPanel' && device.Role === 'Controller' :
      device.Role === 'Scheduler' || device.Role === 'RoomScheduler' || (device.Type === 'RoomScheduler' && !device.Role);
    if (!correct) {
      ready = false;
      if (panel.attempts >= 3 || Date.now() < panel.nextAttempt) continue;
      panel.attempts = (panel.attempts || 0) + 1;
      panel.nextAttempt = Date.now() + 15000;
      await checked(xapi.Command.Peripherals.TouchPanel.Configure({
        ID: panel.id, Location: panel.controller ? 'InsideRoom' : 'OutsideRoom',
        Mode: panel.controller ? 'Controller' : 'RoomScheduler'
      }));
      continue;
    }
    panel.attempts = 0;
    panel.nextAttempt = 0;
    if (panel.controller) {
      const requirement = xapi.Config.Peripherals.Profile.TouchPanels;
      const current = await requirement.get();
      if (monitor !== panelMonitor || monitor.dirty) return false;
      if (current !== 'Minimum1') {
        await checked(requirement.set('Minimum1'));
        if (await requirement.get() !== 'Minimum1') ready = false;
      }
    }
  }
  if (navigatorManager.enabled && monitor === panelMonitor && !monitor.dirty) {
    monitor.verified = ready;
    if (ready && initialized && !lastOperation && !DWS_SEC.BUSY_OPERATION) await verifyStartupStatus();
  }
  return ready;
}

//===========================//
//  INITIALIZATION FUNCTION  //
//===========================//

function init() 
{  
  console.log ("DWS: Starting up as Node.");

  // SET UP WEBVIEW MONITORING FOR NON-ROOM OS MODES.
  if (DWS_SEC.OS_MODE === 'MTR')
  {
    xapi.Status.UserInterface.WebView
    .on(value => {

      if (!value || failed) return;
      if (value.URL && value.URL.startsWith('data:text/html')) WEB_ID = value.id;
      // Startup owns the first display, including the wait for an idle room.
      if (initialized && !applying && !viewWork && CUR_STATE === 'Combined' && WEB_ID && WEB_ID === value.id && value.Status === 'NotVisible') {
        viewWork = startWebApp().catch(() => console.warn('DWS: Unable to restore the combined view.'))
          .then(() => { viewWork = undefined; });
      }
    })
  }

  xapi.Status.Standby.State.on(guardStandby);
  startup = initializeNode().catch(() => {
    failed = true;
    console.error('DWS: Node initialization failed. Workspace commands are blocked.');
    return false;
  });

  // START MONITORING SELECTED INPUT IN CONTAINER OS EXPERIENCES
  if (DWS_SEC.OS_MODE === 'MTR')
  {
    xapi.Status.Video.Input.MainVideoSource.on(async value => {
      if (!(await startup) || failed || applying || CUR_STATE !== 'Split') return;
      if (Number(value) !== 2 && !(DUAL_SCREEN && Number(value) === 3)) return;
      try {
        await checked(xapi.Command.Video.Input.SetMainVideoSource({ ConnectorId: 1, Layout: 'Equal' }));
        if (applying || failed || CUR_STATE !== 'Split') return;
        await checked(xapi.Command.Cameras.SpeakerTrack.Set({ Behavior: 'Closeup' }));
        if (!applying && !failed && CUR_STATE === 'Split') await checked(xapi.Command.Cameras.SpeakerTrack.BackgroundMode.Activate());
      } catch (error) {
        console.warn('DWS: Could not restore the Split camera.');
      }
    });
  }

  xapi.Event.UserInterface.Message.Prompt.Response.on(event => {
    if (splitNotice && splitNotice.timer !== undefined && event.FeedbackId === splitNotice.feedbackId) {
      return refreshSplitNotice(splitNotice);
    }
  });

  xapi.Event.Message.Send.Text.on(async event => {
    if (typeof event !== 'string') return;
    try {
      // Only the live Apply can be renewed. A late message cannot reopen a retired notice.
      if (splitNotice && event === 'DWS4:KeepSplitNotice:' + splitNotice.token) {
        splitNotice.expires = Date.now() + SPLIT_NOTICE_TIMEOUT;
        return;
      }
      if (splitNotice && event === 'DWS4:ClearSplitNotice:' + splitNotice.token) return clearSplitNotice();
      if (!event.startsWith('DWS4:Control:')) {
        if (event.startsWith('DWS4:')) await handleTransition(event);
        return;
      }
      if (!(await startup) || applying || failed || CUR_STATE !== 'Combined' || !controlSession) return;
      const prefix = 'DWS4:Control:' + controlSession + ':';
      if (!event.startsWith(prefix)) return;
      event = event.slice(prefix.length);
      if (event.startsWith('Track:')) return await receiveTracking(event);
      await receiveStandby(event);
    } 
    catch(error) { 
      console.error('DWS: Failed to process Node message or publish its receipt.');
    }
  });

  // Re-read the inventory on reconnect. A connection event alone cannot confirm the role.
  xapi.Status.Peripherals.ConnectedDevice.on(device => {
    if (!panelMonitor || !device || !device.ID) return;
    const panel = panelMonitor.panels.find(item => item.id === device.ID);
    if (!panel) return;
    if (device.Status === 'Disconnected' || device.Status === 'LostConnection') {
      panel.attempts = 0;
      panel.nextAttempt = 0;
    }
    // A late reconnect may precede a usable role or profile readback.
    panelMonitor.until = Math.max(panelMonitor.until, Date.now() + 45000);
    refreshPanels();
  });

  // Register the listeners before reporting a fresh installation to Deployment.
  startup.then(ready => {
    if (ready && CUR_STATE === 'Split' && !DWS_SEC.LAST_OPERATION && !DWS_SEC.BUSY_OPERATION) {
      return verifyStartupStatus();
    }
  });
}

/** Allow the published Split receipt to settle without repeating the write. */
async function verifyStartupStatus() {
  if (navigatorManager.enabled && (!panelMonitor || !panelMonitor.verified || panelMonitor.reported)) return;
  if (panelMonitor) panelMonitor.reported = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
    try {
      const widgets = await xapi.Status.UserInterface.Extensions.Widget.get();
      const status = [].concat(widgets).filter(item => item && item.WidgetId === STATUS_WIDGET);
      if (failed || pending || applying || CUR_STATE !== 'Split') return;
      if (status.length === 1 && status[0].Value === 'DWS4:Idle:Split') {
        console.log('DWS: Node startup readiness verified.');
        return;
      }
    } catch (error) {
      // A missing readback cannot confirm startup.
    }
  }
  console.warn('DWS: Could not verify the Node startup status.');
}

async function setSecondaryState(state, token, settings, checkpoint = {})
{
  // Keep exactly the installed fields in their original order for Deployment Validation.
  const management = ['NAV_MANAGEMENT', 'BOOT_PORTS',
    'NAV_CONTROL_SERIAL', 'NAV_SCHEDULER_SERIAL'].filter(key => DWS_SEC[key] !== undefined);
  // CREATE MACRO BODY
  const dataStr = `/*========================================================================//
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

const VERSION = ${JSON.stringify(DWS_SEC.VERSION)};
const REVISION = ${JSON.stringify(DWS_SEC.REVISION)};
const STATE = '${state}';
const LAST_OPERATION = ${JSON.stringify(token)};
const BUSY_OPERATION = ${JSON.stringify(checkpoint.busy)};
const CAPTURED_OPERATION = ${JSON.stringify(checkpoint.captured)};
const SPLIT_SETTINGS = ${JSON.stringify(settings)};
const SCREENS = ${JSON.stringify(DWS_SEC.SCREENS)};
const NAV_CONTROL = ${JSON.stringify(DWS_SEC.NAV_CONTROL)};
const NAV_SCHEDULER = ${JSON.stringify(DWS_SEC.NAV_SCHEDULER)};
const PLATFORM = ${JSON.stringify(DWS_SEC.PLATFORM)};
const OS_MODE = ${JSON.stringify(DWS_SEC.OS_MODE)};

export default {
  VERSION,
  REVISION,
  STATE,
  LAST_OPERATION,
  BUSY_OPERATION,
  CAPTURED_OPERATION,
  SPLIT_SETTINGS,
  SCREENS, 
  NAV_CONTROL, 
  NAV_SCHEDULER,
${management.map(key => '  ' + key + ': ' + JSON.stringify(DWS_SEC[key]) + ',\n').join('')}  PLATFORM,
  OS_MODE
};`;

  // SAVE STATE MACRO
  try {
    const result = await xapi.Command.Macros.Macro.Save({ Name: 'DWS_State', Overwrite: 'True' }, dataStr);
    if (!result || result.status !== 'OK') return { ok: false };
    console.log('DWS: Saved state set to: ' + state);
    return { ok: true };
  } catch (error) {
    return { ok: false };
  }
}

function validLevel(value, max) {
  return (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
    Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= max;
}

const selections = ['AutoShare', 'Desktop', 'Manual', 'OnConnect'];
const standbyModes = ['Off', 'On'];
const halfwakeModes = ['Auto', 'Manual'];

function validSettings(settings) {
  return !!settings && validLevel(settings.volume, 100) && standbyModes.includes(settings.standby) &&
    halfwakeModes.includes(settings.halfwake) && !!settings.presentation &&
    typeof settings.presentation === 'object' && !Array.isArray(settings.presentation) &&
    presentationInputs.every(id => selections.includes(settings.presentation[id])) &&
    (DWS_SEC.OS_MODE !== 'RoomOS' || validLevel(settings.ultrasound, 90));
}

async function readSplitSettings() {
  const roomOS = DWS_SEC.OS_MODE === 'RoomOS';
  const [volume, standby, halfwake, inputs, ultrasound] = await Promise.all([
    xapi.Status.Audio.Volume.get(),
    xapi.Config.Standby.Control.get(),
    xapi.Config.Standby.Halfwake.Mode.get(),
    Promise.all(presentationInputs.map(id => xapi.Config.Video.Input.Connector[id].PresentationSelection.get())),
    roomOS ? xapi.Config.Audio.Ultrasound.MaxVolume.get() : undefined
  ]);
  const settings = { volume, standby, halfwake, presentation: {} };
  presentationInputs.forEach((id, index) => { settings.presentation[id] = inputs[index]; });
  if (roomOS) settings.ultrasound = ultrasound;
  if (!validSettings(settings)) throw new Error('Invalid Split settings');
  return settings;
}

async function setSecondaryConfig(state, recoveringSplit = false, write = configurationWriter(false)) {
  const combined = state === 'Combined';
  const roomOS = DWS_SEC.OS_MODE === 'RoomOS';
  if ((combined || splitSettings) && !validSettings(splitSettings)) throw new Error('Missing Split settings');
  // A restart may follow authorization before any overrides ran. Only undo
  // settings still at the Combined value. An explicit Split restores all values.
  /** Preserve live edits during interrupted Combine recovery. Explicit Split restores the full snapshot. */
  async function applySetting(setting, config, override, original, choices) {
    if (recoveringSplit) {
      const live = await waitForIdleRecovery(() => config.get(), setting);
      if (choices ? !choices.includes(live) : !validLevel(live, 90)) recoveryReadFailure(setting);
      if (choices ? live !== override : Number(live) !== Number(override)) return;
    }
    if (recoveringSplit) await checked(config.set(original));
    else await write(() => config.set(combined ? override : original));
  }
  if (combined || splitSettings) {
    const volume = recoveringSplit ? await waitForIdleRecovery(() => xapi.Status.Audio.Volume.get(), 'Audio.Volume') : undefined;
    if (recoveringSplit && !validLevel(volume, 100)) recoveryReadFailure('Audio.Volume');
    const setVolume = () => xapi.Command.Audio.Volume.Set({ Level: combined ? 70 : Number(splitSettings.volume) });
    if (!recoveringSplit) await write(setVolume);
    else if (Number(volume) === 70) await checked(setVolume());
  }
  if (combined && !roomOS) await write(startWebApp);
  for (const output of (SINGLE_SCREEN ? [1, 3] : [1, 2, 3])) {
    if (combined) {
      const source = SINGLE_SCREEN || output === 1 ? 2 : 3;
      await write(() => xapi.Command.Video.Matrix.Assign({ Mode: 'Replace', Output: output, SourceId: source }));
    } else {
      await write(() => xapi.Command.Video.Matrix.Reset({ Output: output }));
    }
  }
  // The Node's own OSD is visible again after all display outputs leave the Primary.
  if (!combined && splitNotice) startSplitNotice(splitNotice);
  if (combined || splitSettings) {
    for (const id of presentationInputs) {
      await applySetting('Connector.' + id + '.PresentationSelection',
        xapi.Config.Video.Input.Connector[id].PresentationSelection, 'Manual', splitSettings.presentation[id], selections);
    }
    await applySetting('Standby.Control', xapi.Config.Standby.Control, 'Off', splitSettings.standby, standbyModes);
    await applySetting('Standby.Halfwake.Mode', xapi.Config.Standby.Halfwake.Mode, 'Manual', splitSettings.halfwake, halfwakeModes);
    if (!combined && splitNotice) {
      splitNotice.autoHalfwake = splitSettings.halfwake === 'Auto';
      splitNotice.autoStandby = splitSettings.standby === 'On';
      splitNotice.nextReset = Date.now() + SPLIT_IDLE_REFRESH;
      keepSplitAwake(splitNotice, false);
    }
    if (roomOS) await applySetting('Audio.Ultrasound.MaxVolume', xapi.Config.Audio.Ultrasound.MaxVolume, '0', splitSettings.ultrasound);
  }

  const profile = xapi.Config.Peripherals.Profile;
  if (combined) await write(() => profile.TouchPanels.set('0'));
  await write(() => profile.Cameras.set(combined ? '0' : 'Minimum1'));
  await write(() => profile.Microphones.Ethernet.set(combined ? '0' : 'Minimum1'));
  await write(() => profile.Microphones.Analog.set(combined ? '0' : 'NotSet'));
  await write(() => profile.Microphones.USBInterface.set(combined ? '0' : 'NotSet'));
  await write(() => xapi.Config.Audio.Input.HDMI[2].Mode.set(combined ? 'On' : 'Off'));
  await write(() => xapi.Config.Audio.Input.HDMI[2].VideoAssociation.MuteOnInactiveVideo.set(combined ? 'Off' : 'On'));
  if (roomOS) {
    const dnd = xapi.Command.Conference.DoNotDisturb;
    if (combined) await write(() => dnd.Activate({ Timeout: '20000' }));
    else await write(() => dnd.Deactivate());
  }
  if (!combined) {
    await write(() => xapi.Command.Cameras.SpeakerTrack.BackgroundMode.Deactivate());
    if (!roomOS) {
      WEB_ID = undefined;
      await write(() => xapi.Command.UserInterface.WebView.Clear({ Target: 'Controller' }));
    }
  }
}

function startWebApp()
{
  let html = `<!DOCTYPE html><html lang="en" style="margin: 0; min-height: 100%;"><body style="box-sizing: border-box; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 32px; position: relative; z-index: 0; overflow: hidden; background: radial-gradient(ellipse at 0% 85%, rgba(57, 119, 148, .22), transparent 55%), radial-gradient(ellipse at 85% 0%, rgba(148, 102, 209, .38), transparent 60%), linear-gradient(135deg, #302541, #272341 65%, #3a2b50); color: #fff;"><main aria-labelledby="workspace-message" style="box-sizing: border-box; position: relative; z-index: 1; width: 100%; max-width: 800px; padding: 40px; border: 1px solid rgba(255, 255, 255, .16); border-radius: 12px; background: rgba(15, 27, 39, .82); text-align: center;"><h1 id="workspace-message" style="margin: 0 0 20px;">This workspace is currently in combined mode.</h1><p style="margin: 0;">Please use the primary workspace control panel.</p></main></body></html>`;
  let url = "data:text/html;charset=utf-8," + encodeURI(html).replace(/#/g, "%23");

  return xapi.Command.UserInterface.WebView.Display({ Title: 'Combined Mode', Url: url, Target: 'Controller' });
}

// START THE MACRO
init();