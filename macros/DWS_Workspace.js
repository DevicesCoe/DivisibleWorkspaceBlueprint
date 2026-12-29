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
 * Primary Combine, Split and recovery for the Divisible Workspace Blueprint.
 * createWorkspace owns membership, selection and one transition at a time.
 * Core subscribes once and reads live state. Camera shares the operation for
 * isolation evidence. The lock owner cancels confirmation, poll and repair timers.
 * @module DWS_Workspace
 */

/**
 * @typedef {object} WorkspaceRequest
 * @property {string} id Unique operation ID, renewed only before an unsent Apply.
 * @property {'Combine'|'Split'} action Requested change.
 * @property {string} previous Last completed state.
 * @property {string} target State to publish after verification.
 * @property {number[]} nodes Frozen membership in installation order.
 * @property {string} [peripheralId] Controller initiating the request.
 * @property {string} [feedbackId] Confirmation ID, absent on restart.
 * @property {string} progressId Scoped progress prompt.
 */

/**
 * @typedef {object} Transition
 * @property {string} phase Current in-memory phase, including InvalidRecovery.
 * @property {WorkspaceRequest} [request] Missing only for invalid recovery.
 * @property {'Switch'|'Nodes'|'Primary'} [step] Last verified checkpoint.
 * @property {object[]} [tickets] Node challenges and delivery results.
 * @property {Inventory} [inventory] Expected peripherals and latest observations.
 * @property {object[]} [network] Original per-device addresses, ports and planned destinations.
 * @property {number} [prepareUntil] Conservative local deadline for the live Node challenges.
 * @property {number} [percent] Highest OSD percentage reached during this request.
 * @property {number} [started] Primary migration start in milliseconds since epoch.
 * @property {WorkspaceProgress} [progress] Presentation clock independent of polling and recovery.
 * @property {number} [noticeTimer] Renew participating Node displays until Split completes.
 * @property {number} [timer] Single live confirmation, poll or repair timeout.
 * @property {string|number} [callCount] Last call notification deferred by the lock.
 * @property {number} [activityRevision] Invalidates outstanding idle observations.
 * @property {number} [cameraRevision] Invalidates outstanding isolation checks.
 * @property {Checkpoint} [controlsRepair] Staged target awaiting verified reveal.
 */

/**
 * @typedef {object} WorkspaceProgress
 * @property {number} budget Current step estimate in milliseconds.
 * @property {number} start Current step start in milliseconds since epoch.
 * @property {number} percent Last percentage sent to the OSD.
 * @property {number} floor Starting percentage of the active step.
 * @property {number} ceiling Highest percentage available to this step.
 * @property {string} text Current step description.
 * @property {number} timer Refresh interval handle.
 * @property {Promise<void[]>} [pending] Outstanding progress writes.
 */

/**
 * @param {object} options Dependencies supplied once by the Primary entry.
 * @param {object} options.xapi RoomOS interface.
 * @param {object} options.config Live installation settings.
 * @param {string} options.initialState Saved state, possibly staged for reveal.
 * @param {Function} options.checkedResponse Reject explicit command failures.
 * @param {object} options.linkLocalSwitch Port groups, readback and authorized writes.
 * @param {object} options.storage Checkpoint parsing and verified persistence.
 * @param {object} options.communication Node activity, messages and receipts.
 * @param {object} options.peripherals Inventory, migration and restoration checks.
 * @param {object} options.navigatorManager Live peripheral topology and source-local Boot commands.
 * @param {object} options.ui Room Controls staging and verification.
 * @param {object} options.audio Primary routing and monitoring.
 * @param {object} options.camera Isolation and tracking.
 * @param {Function} options.retryDelay Backoff by one-based delivery attempt.
 * @param {number} options.attempts Maximum Apply attempts after explicit refusal.
 * @param {Function} options.restoreWorkspace Restore unchanged membership on restart.
 * @param {Function} options.handleCallStatus Replay a deferred event after release.
 * @param {Function} options.syncStandby Refresh Primary standby after releasing the workspace.
 * @param {Function} options.canRequest Check call, camera and settings availability.
 * @param {Function} options.hasSettingsSession Check for an open settings session.
 * @param {Function} options.lockSettings Close that session before validation.
 * @returns {object} Live membership, transition, revision and event handlers for Core.
 */
export function createWorkspace({ xapi, config: DWS, initialState, checkedResponse,
  linkLocalSwitch, storage, communication, peripherals, navigatorManager, ui, audio, camera,
  retryDelay, attempts: HTTP_ATTEMPTS, restoreWorkspace, handleCallStatus, syncStandby,
  canRequest, hasSettingsSession, lockSettings }) {
  /** @type {string} Last completed membership after startup reconciliation. */
  let DWS_CUR_STATE = initialState;
  /** @type {number} Retire outstanding controls only after a successful transition. */
  let workspaceRevision = 0;
  /** @type {string} Node 1 selection retained until Split completes. */
  let DWS_COMBINE_NODE1 = 'off';
  /** @type {string} Node 2 selection retained until Split completes. */
  let DWS_COMBINE_NODE2 = 'off';
  /** @type {Transition|undefined} Exclusive lock acquired before the first asynchronous check. */
  let activeTransition;
  /** @type {{controllerId:string, osdId:string, display:Promise<void>}|undefined} Last completion pair, independent of the lock. */
  let completionPrompt;
  /** @type {number} Monotonic suffix shared by requests and recovery prompts. */
  let transitionSequence = 0;
  const READINESS = 'Verifying Codec Readiness';
  const VERIFYING = 'Validating Codec State';
  const CONFIRM_SECONDS = 60;
  // Estimates only. Final verification reserves ten seconds in each profile,
  // but advances solely on evidence. Neither clock authorizes a state change.
  const PROFILES = {
    Combine: [{ migration: 135000, pause: 240000 }, { migration: 155000, pause: 270000 }],
    Split: [{ migration: 155000, pause: 240000 }, { migration: 175000, pause: 270000 }]
  };
  const profile = operation => PROFILES[operation.request.action][needsBoot(operation) ? 1 : 0];
  const MIGRATION_POLL_MS = 3000;
  const MIGRATION_CONFIRM_MS = 1000;

  /**
   * @param {string} WidgetId Validated Node selector.
   * @param {'on'|'off'} value Requested selection from Room Controls.
   * @returns {void} Ignore edits while membership is frozen.
   */
  function selectNode(WidgetId, value) {
    if (activeTransition) return;
    if (WidgetId === 'dws_combine_node1') DWS_COMBINE_NODE1 = value;
    else if (WidgetId === 'dws_combine_node2') DWS_COMBINE_NODE2 = value;
  }

  /**
   * @param {{WidgetId: string, Value?: string}} event Widget action during a transition.
   * @returns {Promise<*>|undefined} Recovery action or frozen selection feedback when applicable.
   */
  function handlePendingWidget({ WidgetId, Value }) {
    if (WidgetId === 'dws_recheck' && activeTransition.phase === 'AwaitingControls') {
      return offerControlsRepair(activeTransition);
    }
    if (WidgetId === 'dws_recheck' && activeTransition.phase === 'InvalidRecovery') {
      return reportWriteFailure('recovery', 'Check DWS_State and installation settings');
    }
    if (['dws_recheck', 'dws_combine', 'dws_split'].includes(WidgetId) && isNodeCheckPending()) {
      return showNodeCheck(activeTransition, activeTransition.phase === 'ReadyToContinue', activeTransition.summary);
    }
    if (WidgetId !== 'dws_combine_node1' && WidgetId !== 'dws_combine_node2') return;
    // Undo a change to the frozen selection on the originating controller.
    const selected = WidgetId === 'dws_combine_node1' ? DWS_COMBINE_NODE1 : DWS_COMBINE_NODE2;
    if (Value !== selected) {
      return ui.setWidget({ WidgetId, Value: selected })
        .catch(() => console.warn('DWS: Could not restore the selected workspace.'));
    }
  }

  /**
   * @param {object} event Cleared prompt from Core.
   * @returns {Promise<void>|undefined} Dismiss the paired OSD, restore repair access or release an unconfirmed request.
   * @roomosxapi https://roomos.cisco.com/xapi/Event.UserInterface.Message.Prompt.Cleared/
   */
  function clearPrompt(event) {
    if (completionPrompt && event.FeedbackId === completionPrompt.controllerId) {
      const { display, osdId } = completionPrompt;
      completionPrompt = undefined;
      return display.then(() => clearPromptTarget(osdId, 'OSD'));
    }
    const repair = activeTransition;
    if (repair && repair.phase === 'AwaitingControls' && repair.checkId && event.FeedbackId === repair.checkId) {
      repair.checkId = undefined;
      // Restore a way to request a fresh prompt if the previous panel write failed.
      if (repair.controlsStaged) return restoreRepairAccess(repair);
      return;
    }
    const operation = findConfirmation(event);
    if (operation) cancelConfirmation(operation);
  }

  /**
   * @param {object} value Response from the originating controller, when identified.
   * @returns {Promise<void>|undefined} Run the matching action once or ignore stale feedback.
   */
  function respondToPrompt(value) {
    if (activeTransition && activeTransition.progress && value.FeedbackId === activeTransition.request.progressId) {
      // Only the OSD has a percentage option. A tap restores that prompt alone.
      return refreshProgress(activeTransition, 'response');
    }
    if (activeTransition && activeTransition.phase === 'AwaitingControls' &&
        activeTransition.checkId && value.FeedbackId === activeTransition.checkId && value.OptionId === '1') {
      const request = activeTransition.request;
      if (request.action === 'Combine' && request.peripheralId && value.PeripheralId &&
          request.peripheralId !== value.PeripheralId) return;
      return retryControls(activeTransition);
    }
    if (isNodeCheckPending() && activeTransition.checkId && value.FeedbackId === activeTransition.checkId) {
      if (activeTransition.request.action !== 'Split' && value.PeripheralId && activeTransition.request.peripheralId &&
          value.PeripheralId !== activeTransition.request.peripheralId) return;
      if (value.OptionId === '1') return checkNodes(activeTransition);
      activeTransition.checkId = undefined;
      return;
    }
    const operation = findConfirmation(value);
    if (operation) {
      if (value.OptionId === '1') return executeTransition(operation, operation.request.peripheralId || value.PeripheralId);
      return cancelConfirmation(operation);
    }
  }

  /**
   * Establish the lock before Core subscribes, even for damaged records.
   * @param {Checkpoint} pending Persisted transition.
   * @returns {void} Keep the previous membership until verified reveal.
   */
  function lockRecovery(pending) {
    activeTransition = restoreTransition(pending) || { phase: 'InvalidRecovery' };
    if (activeTransition.request) DWS_CUR_STATE = activeTransition.request.previous;
  }

  /**
   * @param {Checkpoint} [record] Last completed record after a failed camera check.
   * @param {string|number} [calls] Latest startup call count.
   * @returns {boolean} Whether a matching finalization can be held for recovery.
   */
  function lockLastPrimary(record, calls) {
    const recovery = record && record.finalizing === true && restoreTransition(record);
    if (!recovery) return false;
    activeTransition = recovery;
    DWS_CUR_STATE = recovery.request.previous;
    recovery.callCount = calls;
    return true;
  }

  /**
   * @param {string} [reason] Isolation failure requiring a fresh operator check.
   * @returns {Promise<void|boolean>} Reconcile the startup lock or report invalid evidence.
   */
  async function recoverWorkspace(reason) {
    const operation = activeTransition;
    const message = await pendingControls(operation);
    if (!operation.request) return reportWriteFailure('recovery', message);
    if (operation.step !== 'Switch') startSplitNotices(operation);
    if (reason) return holdTransition(operation, reason);
    return checkNodes(operation);
  }

  /**
   * @param {string|number} event Active call count while the transition owns the room.
   * @returns {Promise<boolean>|undefined} Immediate isolation on call entry. Replay only the latest count on release.
   */
  function deferCall(event) {
    noteActivity();
    activeTransition.callCount = event;
    if (Number(event) > 0) return camera.guardPendingCamera(activeTransition);
  }

  /**
   * Show recovery controls without advertising an uncommitted target.
   * @param {Transition} operation Pending transition or invalid recovery.
   * @returns {Promise<string>} Status message even if the panel cannot be verified.
   */
  async function pendingControls(operation) {
    const message = operation.request ? operation.request.action + ' Pending' : 'Check DWS_State and installation settings';
    try {
      await ui.savePendingControls(message, !!operation.controlsRepair);
      operation.controlsStaged = false;
    } catch (error) {
      console.warn('DWS: Could not display recovery controls.');
    }
    return message;
  }

  /**
   * @param {string} state Workspace state.
   * @returns {number[]} Ordered membership, empty for Split or unsupported states.
   */
  function participatingNodes(state) {
    if (state === 'Combined Node1') return [1];
    if (DWS.NWAY === 'Three Way' && state === 'Combined Node2') return [2];
    if (DWS.NWAY === 'Three Way' && state === 'Combined All') return [1, 2];
    return [];
  }

  /**
   * @returns {string|undefined} Combined target, absent when Three-Way has no selection.
   */
  function selectedWorkspace() {
    if (DWS.NWAY === 'Two Way') return 'Combined Node1';
    if (DWS_COMBINE_NODE1 === 'on') return DWS_COMBINE_NODE2 === 'on' ? 'Combined All' : 'Combined Node1';
    if (DWS_COMBINE_NODE2 === 'on') return 'Combined Node2';
  }

  /**
   * @param {'Combine'|'Split'} action Requested change.
   * @param {string} [peripheralId] Originating controller.
   * @returns {Transition|undefined} Frozen request and mutable progress, absent for an invalid change.
   */
  function createTransition(action, peripheralId) {
    const previous = DWS_CUR_STATE;
    const splitting = action === 'Split';
    if (splitting && previous === 'Split') return;
    if (!splitting && previous !== 'Split') return;
    const target = splitting ? 'Split' : selectedWorkspace();
    const nodes = participatingNodes(splitting ? previous : target);
    if (!nodes.length) return;
    const id = Date.now() + '_' + (++transitionSequence) + '_' + Math.floor(Math.random() * 1000000000);
    const request = Object.freeze({
      id, action, previous, target, nodes: Object.freeze(nodes), peripheralId,
      feedbackId: 'confirm' + action + '_' + id, progressId: 'progress_' + id
    });
    return { request, phase: 'Validating' };
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {void} Release the owning lock and replay deferred isolation and call events.
   */
  function finishTransition(operation) {
    if (activeTransition !== operation) return;
    clearTimeout(operation.timer);
    if (operation.noticeTimer !== undefined) {
      clearInterval(operation.noticeTimer);
      updateSplitNotices(operation, 'ClearSplitNotice');
    }
    activeTransition = undefined;
    syncStandby();
    if (operation.interruptedSource && DWS_CUR_STATE === operation.request.previous) {
      camera.guardManualSource(operation.interruptedSource).catch(() => console.warn('DWS: Camera recheck failed.'));
    }
    if (operation.callCount !== undefined) handleCallStatus(operation.callCount);
    // Each deferred retry checks membership and the latest call event again.
    for (const retry of operation.cleanupRetries || []) retry();
  }

  /**
   * @param {'Combine'|'Split'} action Requested change.
   * @param {string} [peripheralId] Originating controller.
   * @returns {Promise<void>} Transfer outstanding corrections and prompt the initiating controller.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Display/
   */
  async function requestTransition(action, peripheralId) {
    if (activeTransition || !canRequest()) return;
    const operation = createTransition(action, peripheralId);
    if (!operation) {
      if (action === 'Combine' && DWS_CUR_STATE === 'Split') {
        await workspaceAlert({
          Duration: '0', PeripheralId: peripheralId, Title: 'Selection Required',
          Text: 'Please select one or more Workspace(s).'
        }, 'DWS: Could not display selection alert.');
      }
      return;
    }

    activeTransition = operation;
    try {
      if (camera.transferCorrection(operation)) {
        if (!(await camera.guardPendingCamera(operation))) return finishTransition(operation);
      }
      if (hasSettingsSession()) await lockSettings();
      operation.phase = 'AwaitingConfirmation';
      operation.timer = setTimeout(() => cancelConfirmation(operation), CONFIRM_SECONDS * 1000);
      await checkedResponse(xapi.Command.UserInterface.Message.Prompt.Display({
        PeripheralId: peripheralId, FeedbackId: operation.request.feedbackId, Duration: CONFIRM_SECONDS,
        'Option.1': 'Yes', 'Option.2': 'No', Title: 'Confirm ' + action + ' Room Request',
        Text: 'This process takes approximately 2 minutes to complete. Do you want to proceed?'
      }));
    } catch (error) {
      if (operation.phase === 'Validating' || operation.phase === 'AwaitingConfirmation') {
        console.error('DWS: Could not request ' + action + ' confirmation.');
        finishTransition(operation);
      }
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {void} Release only a still-unconfirmed request.
   */
  function cancelConfirmation(operation) {
    if (operation.phase === 'AwaitingConfirmation') finishTransition(operation);
  }

  /**
   * @param {object} event Prompt response or dismissal.
   * @returns {Transition|undefined} Current matching confirmation, ignoring obsolete or foreign events.
   */
  function findConfirmation(event) {
    if (!activeTransition || activeTransition.phase !== 'AwaitingConfirmation') return;
    const request = activeTransition.request;
    if (event.FeedbackId !== request.feedbackId) return;
    if (request.peripheralId && event.PeripheralId && request.peripheralId !== event.PeripheralId) return;
    return activeTransition;
  }

  // DWS4 uses a hidden Node status widget. A fresh Ready proves the Node is running
  // before a VLAN change. Applied covers local commands and state persistence,
  // not subsequent peripheral migration. Missing or ambiguous status fails closed.
  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<boolean>} True only with fresh challenges from every participant.
   */
  async function prepareNodes(operation) {
    const { action, id, nodes } = operation.request;
    if (nodes.length > 1 && String(DWS.NODE1_HOST).toLowerCase() === String(DWS.NODE2_HOST).toLowerCase()) {
      await reportWriteFailure(action, 'Node 1 and Node 2 have the same address');
      return false;
    }
    // Start our deadline before delivery. No clock synchronization is needed.
    operation.prepareUntil = Date.now() + 90000;
    operation.tickets = nodes.map(node => ({ node, key: action + ':' + id + '_' + node, result: 'Unconfirmed' }));
    const prepare = async ticket => {
      const sent = await communication.sendMessage(ticket.node, 'DWS4:Prepare:' + ticket.key);
      if (sent.ok) await communication.waitForNode(ticket, true, 4);
    };
    await Promise.all(operation.tickets.map(prepare));
    const missing = operation.tickets.filter(ticket => !ticket.token);
    if (!missing.length) return true;
    const rooms = missing.map(ticket => 'Node ' + ticket.node).join(', ');
    await reportWriteFailure(action, 'Check the state and connectivity of ' + rooms);
    return false;
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Record receipts, reconciling uncertain delivery without replay.
   */
  async function applyNodes(operation) {
    startSplitNotices(operation);
    await Promise.all(operation.tickets.map(async ticket => {
      // A timeout can follow delivery. Read the result without resending an ambiguous command.
      for (let attempt = 1; ; attempt++) {
        const response = await communication.sendMessage(ticket.node, 'DWS4:Apply:' + ticket.token);
        if (!response.ok) {
          console.error('DWS: ' + operation.request.action + ' ' + operation.request.id +
            ' Apply to Node ' + ticket.node + ' attempt ' + attempt + ': ' + response.reason);
        }
        if (attempt >= HTTP_ATTEMPTS || ![429, 503].includes(response.status)) break;
        await retryDelay(attempt);
        const evidence = await applyEvidence(operation);
        if (!evidence.current()) {
          // Other Nodes may have applied already. Keep the Nodes checkpoint.
          ticket.result = 'retry blocked';
          return;
        }
      }
      ticket.result = await communication.waitForNode(ticket, false, 12);
    }));
  }

  // DWS_State retains the last completed workspace until verification succeeds.
  // Bind recovery to the same port groups, hosts and device identities without saving credentials.
  /**
   * @param {WorkspaceRequest} request Frozen workspace request.
   * @param {Inventory} inventory Expected peripherals for this transition.
   * @returns {object} Scope to compare with the saved checkpoint on restart.
   */
  function recoveryScope(request, inventory) {
    return {
      topology: DWS.NWAY, mode: DWS.OS_MODE, model: DWS.SWITCH_TYPE,
      groups: linkLocalSwitch.vlanGroups(request.nodes, request.action === 'Split'),
      hosts: request.nodes.map(node => DWS['NODE' + node + '_HOST']),
      ...(navigatorManager.enabled ? { management: DWS.NAV_MANAGEMENT,
        serials: request.nodes.map(n => [DWS['NODE' + n + '_NAV_CONTROL_SERIAL'], DWS['NODE' + n + '_NAV_SCHEDULER_SERIAL'] || null]) } : {}),
      devices: inventory.devices.map(device => [device.id, device.role, device.target])
    };
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {'Switch'|'Nodes'|'Primary'} step Next phase to reconcile on restart.
   * @returns {Checkpoint} Scope and ordered tokens for the current membership.
   */
  function recoveryRecord(operation, step) {
    const { request, tickets, inventory } = operation;
    return {
      version: 1, step, id: request.id, previous: request.previous, target: request.target,
      tokens: tickets.map(ticket => ticket.token), scope: recoveryScope(request, inventory),
      network: operation.network, started: operation.started
    };
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {'Switch'|'Nodes'|'Primary'} step Next phase to reconcile on restart.
   * @returns {Promise<boolean>} Advance the live step only after verified persistence.
   */
  async function checkpoint(operation, step) {
    const result = await storage.setPrimaryState(operation.request.previous, recoveryRecord(operation, step));
    if (result.ok) operation.step = step;
    return result.ok;
  }

  /**
   * Rebuild scope from the installation. Never use a saved host or port as a command destination.
   * @param {Checkpoint} pending Saved checkpoint or last completed Primary record.
   * @returns {Transition|undefined} Locked operation only for a matching installation.
   */
  function restoreTransition(pending) {
    const parsed = storage.parseCheckpoint(DWS_CUR_STATE, pending);
    if (!parsed) return;
    const { action, nodes, tickets } = parsed;
    const { id, previous, target, step, started } = pending;
    const request = Object.freeze({ id, action, previous, target, nodes: Object.freeze(nodes), progressId: 'progress_' + id });
    const inventory = peripherals.expectedPeripherals(nodes, action === 'Combine');
    if (!inventory || JSON.stringify(pending.scope) !== JSON.stringify(recoveryScope(request, inventory))) return;
    let network;
    if (navigatorManager.enabled) {
      try {
        network = navigatorManager.plan(pending.network, request, pending.scope.groups);
        if (JSON.stringify(network) !== JSON.stringify(pending.network)) return;
      } catch (error) {
        return;
      }
    }
    return { request, inventory, network, tickets, step, started: step === 'Primary' ? Math.min(started, Date.now()) : undefined,
      phase: 'Recovering', restarted: true };
  }

  // Read-only checks never issue PATCH, Prepare or Apply. A fresh Continue
  // revalidates the same outcome before performing any remaining work.
  /**
   * @param {Transition} operation Current lock owner.
   * @param {boolean} confirmed Offer Continue instead of Check Again.
   * @param {string} [reason] Override the receipt summary.
   * @returns {Promise<void>} Retain the lock and retire the prompt ID on display failure.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Display/
   */
  async function showNodeCheck(operation, confirmed, reason) {
    if (operation !== activeTransition) return;
    if (operation.progress) await clearProgress(operation);
    if (operation.controlsStaged) await pendingControls(operation);
    operation.phase = confirmed ? 'ReadyToContinue' : 'AwaitingNodeCheck';
    const results = operation.tickets.map(ticket => 'Node ' + ticket.node + ' ' + ticket.result).join(', ');
    const summary = reason || (operation.restorationPaused ?
      (operation.inventory.pending.slice(0, 3).join(', ') || 'Peripherals verified') : results);
    operation.summary = summary;
    const checkId = 'nodeCheck_' + operation.request.id + '_' + (++transitionSequence) + '_' + Math.floor(Math.random() * 1000000000);
    operation.checkId = checkId;
    // The Controller that initiated Split may already have moved back to its Node.
    const destination = operation.request.action === 'Split' || operation.restarted ? {} :
      { PeripheralId: operation.request.peripheralId };
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Prompt.Display({
        FeedbackId: checkId, ...destination,
        Duration: 0, Title: operation.request.action + ' Pending',
        Text: summary + (confirmed ? '. Continue on the Primary?' : '. Check the switch and Nodes before continuing.'),
        'Option.1': confirmed ? 'Continue' : 'Check Again', 'Option.2': 'Close'
      }));
    } catch (error) {
      if (operation !== activeTransition || operation.checkId !== checkId || !isNodeCheckPending()) return;
      operation.checkId = undefined;
      await reportWriteFailure(operation.request.action, summary);
    }
  }

  /**
   * @param {object} ticket Node challenge and most recent result.
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<string>} Matching receipt, previous mode, preparation requirement or Unconfirmed.
   */
  async function observeTicket(ticket, operation) {
    const { receipt: value } = await communication.readNodeStatus(ticket.node);
    const receipt = communication.nodeReceipt(ticket, value);
    if (receipt) return receipt;
    if (operation.step !== 'Switch' || !value) return 'Unconfirmed';

    // Only this checkpoint proves we never issued Apply. A reboot can replace
    // Ready with the restored mode or the receipt of a previous operation.
    const action = operation.request.action;
    const previous = action === 'Combine' ? 'Split' : 'Combined';
    if (value === 'DWS4:Ready:' + ticket.token || value === 'DWS4:Idle:' + previous) return previous;
    const prior = value.match(/^DWS4:(Applied|Ready):(Combine|Split):\d{1,16}_\d{1,10}_\d{1,10}_([12]):\d{1,16}_\d{1,10}$/);
    if (prior && Number(prior[3]) === ticket.node) {
      if (prior[1] === 'Applied' && prior[2] !== action) return previous;
      // Recovery itself may have stopped after renewing only one challenge.
      // This allows another Prepare only, never clearance or Apply.
      if (prior[1] === 'Ready' && prior[2] === action) return 'Needs preparation';
    }
    return 'Unconfirmed';
  }

  /**
   * @param {Transition} operation Transition whose Node receipts must also be refreshed.
   * @returns {Promise<'target'|'previous'|'unknown'>} Current VLAN evidence without issuing writes.
   */
  async function observeOperation(operation) {
    const [observed, results] = await Promise.all([
      linkLocalSwitch.observedVLANs(operation.request),
      Promise.all(operation.tickets.map(ticket => observeTicket(ticket, operation)))
    ]);
    operation.tickets.forEach((ticket, index) => { ticket.result = results[index]; });
    return observed;
  }

  /**
   * Recheck the current operation before offering Continue or resuming authorized work.
   * @param {Transition} operation Current transition.
   * @returns {Promise<void>} Leave the operation locked when evidence is incomplete.
   */
  async function checkNodes(operation) {
    const startup = operation.phase === 'Recovering';
    const resume = operation.phase === 'ReadyToContinue';
    const { request, tickets } = operation;
    operation.phase = 'CheckingNodes';
    try {
      if (operation.restorationPaused) {
        const restored = await peripherals.checkMigration(operation) && await destinationReady(operation);
        if (!restored || !resume) return showNodeCheck(operation, restored);
      }
      const observed = await observeOperation(operation);
      if (observed === 'unknown') return showNodeCheck(operation, false, 'Switch VLANs unconfirmed');
      if (operation.step === 'Switch') {
        const original = request.action === 'Combine' ? 'Split' : 'Combined';
        const unchanged = observed === 'previous';
        const eligible = tickets.every(ticket => ticket.result === original ||
          (!unchanged && ticket.result === 'Needs preparation'));
        if (!eligible) return showNodeCheck(operation, false);
        const reason = unchanged ? 'Original VLANs and Node states confirmed' : 'VLANs changed. Node changes have not started';
        // Never turn a stale Continue for one outcome into approval for a different one.
        const authorized = (startup && unchanged) || (resume && operation.observed === observed);
        if (!authorized) {
          operation.observed = observed;
          return showNodeCheck(operation, true, reason);
        }
        if (!unchanged && !(await camera.guardPendingCamera(operation))) return holdTransition(operation, 'Primary camera unconfirmed');
        if (!(await validateTransition(operation))) return showNodeCheck(operation, false, 'Workspace availability unconfirmed');
        if (unchanged) return clearUnchanged(operation);
        return await resumeUnsent(operation);
      }
      if (observed !== 'target') return showNodeCheck(operation, false, 'Switch VLANs unconfirmed');
      if (!tickets.every(ticket => ticket.result === 'Applied')) return showNodeCheck(operation, false);
      if (!startup && !resume) return showNodeCheck(operation, true);
      if (!(await camera.guardPendingCamera(operation))) return holdTransition(operation, 'Primary camera unconfirmed');
      if (!(await validateTransition(operation))) return showNodeCheck(operation, false, 'Workspace availability unconfirmed');
      if (operation.restorationPaused) return finishMigration(operation);
      return completePrimary(operation);
    } catch (error) {
      return showNodeCheck(operation, false, 'Could not verify the current operation');
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Restore the previous workspace or hold the checkpoint on uncertain evidence.
   * @throws {Error} Workspace restoration failed.
   */
  async function clearUnchanged(operation) {
    const previous = operation.request.previous;
    if (navigatorManager.enabled && (!(await originalInventory(operation)) || !(await networkMatches(operation, 'restored')))) {
      return holdTransition(operation, 'Check the original peripheral connections');
    }
    if (operation.restarted && !(await camera.guardPendingCamera(operation))) return holdTransition(operation, 'Primary camera unconfirmed');
    if (!(await storage.setPrimaryState(previous)).ok) return holdTransition(operation, 'Could not clear the interrupted request');
    if (operation.progress) await clearProgress(operation);
    if (operation.restarted) await restoreWorkspace();
    finishTransition(operation);
  }

  /**
   * @param {Transition} operation Switch checkpoint with target VLANs and no Apply sent.
   * @returns {Promise<void>} Start Apply only after renewed readiness and fresh switch and activity checks.
   */
  async function resumeUnsent(operation) {
    // Prepare again because the old challenge may have expired during the restart.
    const request = operation.request;
    transitionSequence = Math.max(transitionSequence, Number(request.id.split('_')[1]));
    const id = Date.now() + '_' + (++transitionSequence) + '_' + Math.floor(Math.random() * 1000000000);
    // Renew the Node challenge without changing the progress prompt identity.
    const next = { request: Object.freeze({ ...request, id }) };
    await displayPhase(operation, READINESS, 0, 4);
    if (!(await prepareNodes(next))) return showNodeCheck(operation, false, 'Could not renew Node readiness');
    operation.request = next.request;
    operation.tickets = next.tickets;
    operation.prepareUntil = next.prepareUntil;
    if (!(await checkpoint(operation, 'Switch'))) return holdTransition(operation, 'Could not renew the saved request');
    if (await linkLocalSwitch.observedVLANs(operation.request) !== 'target' || !(await validateTransition(operation))) {
      return showNodeCheck(operation, false, 'VLANs or workspace availability unconfirmed');
    }
    return startNodeChanges(operation);
  }

  /**
   * @returns {boolean|undefined} Whether a locked operation accepts a fresh recovery prompt.
   */
  function isNodeCheckPending() {
    return activeTransition && (activeTransition.phase === 'AwaitingNodeCheck' || activeTransition.phase === 'ReadyToContinue');
  }

  /**
   * Recheck the participating rooms and camera for this attempt. Dispatch in
   * the same turn as the final revision checks so queued events cannot intervene.
   * @param {Transition} operation Active workspace transition.
   * @param {number} attempt One-based PATCH attempt.
   * @param {function():Promise<object>} patch Submit one normalized switch request.
   * @returns {Promise<object>} HTTP result, initial cancellation or pending failure.
   */
  async function authorizeSwitchPatch(operation, attempt, patch) {
    operation.phase = 'Revalidating';
    if (!(await validateTransition(operation))) {
      if (attempt === 1) return { cancelled: true };
      return { ok: false, reason: 'Workspace availability changed before switch retry' };
    }
    if (navigatorManager.enabled && (!(await challengesCurrent(operation)) ||
        await linkLocalSwitch.observedVLANs(operation.request) !== 'previous' ||
        !(await networkMatches(operation, 'departed')))) {
      return { ok: false, reason: 'Peripheral connections or VLANs changed before switching' };
    }
    // A retry or a remote availability read can outlive a camera correction.
    const revision = operation.cameraRevision;
    if (!(await camera.guardPendingCamera(operation)) || revision !== operation.cameraRevision ||
        operation.verifiedActivity !== operation.activityRevision || operation.callCount > 0) {
      return { ok: false, reason: 'Primary camera or availability unconfirmed' };
    }
    if (navigatorManager.enabled && Date.now() >= operation.prepareUntil) {
      return { ok: false, reason: 'Node readiness expired before switching' };
    }
    operation.phase = 'ChangingVLANs';
    // Dispatch before any UI await so the authorization is still current.
    const [result] = await Promise.all([patch(), configurationPhase(operation, 'Switching VLANs', 5)]);
    return result;
  }

  // Before Boot or clearing an unchanged checkpoint, prove the selected panels are still on their original codecs.
  async function originalInventory({ request }) {
    const combining = request.action === 'Split';
    const inventory = peripherals.expectedPeripherals(request.nodes, combining);
    return !!inventory && peripherals.checkMigration({
      request: { nodes: request.nodes, action: combining ? 'Combine' : 'Split' }, inventory
    });
  }

  async function challengesCurrent(operation) {
    const checks = await Promise.all(operation.tickets.map(async ticket => {
      const status = await communication.readNodeStatus(ticket.node);
      return status.receipt === 'DWS4:Ready:' + ticket.token;
    }));
    return checks.every(Boolean) && Date.now() < operation.prepareUntil;
  }

  async function prepareNetwork(operation, groups) {
    const { request, tickets } = operation;
    const assignments = await Promise.all(tickets.map(async ticket => {
      const expected = navigatorManager.assignment(ticket.node);
      const status = await communication.readNodeStatus(ticket.node);
      return status.receipt === 'DWS4:Ready:' + ticket.token &&
        status.navigator === 'DWS4:Panels:' + ticket.token + ':' + expected;
    }));
    if (!assignments.every(Boolean) || !(await originalInventory(operation)) ||
        await linkLocalSwitch.observedVLANs(request) !== 'previous') return false;
    const rows = await navigatorManager.snapshot(request.nodes, peripherals.nodeNetwork);
    operation.network = navigatorManager.plan(rows, request, groups);
    const movers = operation.network.filter(row => row.target !== row.room);
    console.log('DWS: ' + request.action + ' moving peripherals ' + movers.length +
      ', conflicting addresses on ' + movers.filter(row => row.boot).length + ' devices');
    return true;
  }

  function needsBoot(operation) {
    return !!operation.network && operation.network.some(row => row.boot);
  }

  async function networkMatches(operation, stage) {
    if (!navigatorManager.enabled) return true;
    try {
      const departures = stage === 'departed' ? operation.network.filter(row => row.boot) : [];
      const rows = await navigatorManager.snapshot(operation.request.nodes, peripherals.nodeNetwork, departures);
      return navigatorManager.matches(operation.network, rows, stage);
    } catch (error) {
      return false;
    }
  }

  async function destinationReady(operation) {
    if (await networkMatches(operation, 'destination')) return true;
    operation.inventory.pending.push('Peripheral addresses or connections unconfirmed');
    return false;
  }

  // Send once. Delivery uncertainty can only be resolved by the exact Node receipt.
  async function requestBoot(operation, ticket, deadline) {
    const selection = operation.network.filter(row => row.boot && row.room === ticket.node).map(navigatorManager.selector);
    if (!selection.length) return true;
    await communication.sendMessage(ticket.node, 'DWS4:Boot:' + ticket.token + ':' + selection.join(','));
    while (Date.now() < deadline) {
      const status = await communication.readNodeStatus(ticket.node);
      if (status.receipt !== 'DWS4:Ready:' + ticket.token) return false;
      if (status.navigator === 'DWS4:Booted:' + ticket.token) return true;
      if (status.navigator === 'DWS4:Blocked:' + ticket.token) return false;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return false;
  }

  async function bootConflicts(operation, groups) {
    operation.phase = 'Booting';
    await displayPhase(operation, 'Initializing Peripheral Migration', 5, 9, 10000);
    const { request } = operation;
    const deadline = Math.min(operation.prepareUntil, Date.now() + 30000);
    const authorize = async () => operation === activeTransition && await challengesCurrent(operation) &&
      await linkLocalSwitch.observedVLANs(request) === 'previous' &&
      await networkMatches(operation, 'original') && await validateTransition(operation) &&
      operation === activeTransition && !(operation.callCount > 0) && Date.now() < deadline;
    if (request.action === 'Split') {
      const selection = operation.network.filter(row => row.boot).map(navigatorManager.selector);
      const ports = groups.reduce((all, group) => all.concat(group.ports), []);
      if (!await navigatorManager.boot(selection, ports, authorize)) return false;
    } else {
      if (!await authorize()) return false;
      const results = await Promise.all(operation.tickets.map(ticket => requestBoot(operation, ticket, deadline)));
      if (!results.every(Boolean)) return false;
    }
    // Require a complete source read with every selected device offline. The
    // PATCH authorization independently repeats this check, including on retries.
    while (Date.now() < deadline) {
      if (await networkMatches(operation, 'departed')) return Date.now() < deadline;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return false;
  }

  /**
   * Prepare the selected Nodes and save the Switch checkpoint before any PATCH.
   * @param {Transition} operation Confirmed transition with frozen membership.
   * @param {string} [peripheralId] Controller that confirmed the request.
   * @returns {Promise<void>} Continue to Apply, clear cancellation or hold for recovery.
   */
  async function executeTransition(operation, peripheralId) {
    const { action, nodes } = operation.request;
    clearTimeout(operation.timer);
    operation.phase = 'PreparingNodes';
    try {
      await ui.closeRoomControls(action, peripheralId);
      operation.inventory = peripherals.expectedPeripherals(nodes, action === 'Combine');
      if (!operation.inventory) return failTransition(operation, 'Check the configured microphone and Navigator identities');
      if (!(await validateTransition(operation))) return finishTransition(operation);
      if (!(await prepareNodes(operation))) return finishTransition(operation);
      const groups = linkLocalSwitch.vlanGroups(nodes, action === 'Split');
      if (!groups.length) {
        return failTransition(operation, 'Unsupported switch or port group');
      }
      // Reject incomplete wiring or address evidence before the first durable change.
      if ((DWS.NAV_MANAGEMENT && !navigatorManager.enabled) ||
          (navigatorManager.enabled && !(await prepareNetwork(operation, groups).catch(() => false)))) {
        return failTransition(operation, 'Check peripheral identities, connections and VLANs');
      }
      // No PATCH until the original state and the exact challenges survive a reboot.
      operation.phase = 'SavingRequest';
      if (!(await checkpoint(operation, 'Switch'))) {
        return failTransition(operation, 'Primary state could not be saved before the switch change');
      }
      if (needsBoot(operation) && !(await bootConflicts(operation, groups))) {
        return holdTransition(operation, 'Peripheral restart unconfirmed. Check the selected peripherals');
      }
      const change = await linkLocalSwitch.setVLANs(groups,
        (attempt, patch) => authorizeSwitchPatch(operation, attempt, patch));
      if (change.cancelled) return needsBoot(operation) ?
        holdTransition(operation, 'Check the peripheral connections before continuing') : clearUnchanged(operation);
      if (!change.ok) return holdTransition(operation, change.reason);
      return startNodeChanges(operation);
    } catch (error) {
      return failTransition(operation, 'Workspace change failed during ' + operation.phase);
    }
  }

  // A presentation can begin and end while a remote activity read is outstanding.
  /**
   * @returns {void} Invalidate idle evidence for the current transition synchronously.
   */
  function noteActivity() {
    if (activeTransition) activeTransition.activityRevision = (activeTransition.activityRevision || 0) + 1;
  }

  // Each concurrent retry owns its own observations. Check them synchronously
  // at delivery, including events queued while the final read was resolving.
  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<{revision:number|undefined,current:Function}>} Check the live predicate immediately before Node delivery.
   */
  async function applyEvidence(operation) {
    const revision = operation.cameraRevision;
    const activity = operation.activityRevision;
    let ready = false;
    try {
      ready = operation === activeTransition && !(operation.callCount > 0) &&
        await camera.guardPendingCamera(operation) && revision === operation.cameraRevision &&
        await validateTransition(operation) && await localActivity() === 'idle';
    } catch (error) {
      console.warn('DWS: Could not verify Node delivery conditions.');
    }
    return {
      revision,
      current: () => ready && operation === activeTransition && operation.step === 'Nodes' &&
        (!navigatorManager.enabled || Date.now() < operation.prepareUntil) &&
        revision === operation.cameraRevision && activity === operation.activityRevision && !(operation.callCount > 0)
    };
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Save Nodes before delivery and restore Switch only when no Apply was issued.
   */
  async function startNodeChanges(operation) {
    try {
      // Preserve the unsent checkpoint so Continue can renew an expired offer
      // after a slow switch readback without replaying Boot or PATCH.
      if (navigatorManager.enabled && !(await challengesCurrent(operation))) {
        return holdTransition(operation, 'Node readiness unconfirmed after switching');
      }
      // A Switch checkpoint guarantees that Apply was never issued. From this
      // point on even a missing receipt cannot authorize a second delivery.
      if (!(await checkpoint(operation, 'Nodes'))) return holdTransition(operation, 'Could not save Node checkpoint');
      operation.phase = 'CheckingNodes';
      const evidence = await applyEvidence(operation);
      if (!evidence.current()) {
        // No delivery took place. Preserve that evidence before offering another attempt.
        if (!(await checkpoint(operation, 'Switch'))) return holdTransition(operation, 'Could not save unsent Node status');
        if (evidence.revision !== operation.cameraRevision) return holdTransition(operation, 'Primary camera unconfirmed');
        return holdTransition(operation, operation.callCount > 0 ? 'Primary is in use' : 'Workspace availability unconfirmed');
      }
      operation.phase = 'ConfiguringNodes';
      await Promise.all([applyNodes(operation), configurationPhase(operation, 'Setting Display Configuration', 10)]);
      if (operation.tickets.some(ticket => ticket.result !== 'Applied')) return showNodeCheck(operation, false);
      return completePrimary(operation);
    } catch (error) {
      return holdTransition(operation, 'Could not verify Node changes');
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Configure only after the Primary checkpoint and renewed availability.
   */
  async function completePrimary(operation) {
    const { action } = operation.request;
    try {
      if (operation.step !== 'Primary') {
        operation.phase = 'SavingState';
        operation.started = Date.now();
        if (!(await checkpoint(operation, 'Primary'))) return holdTransition(operation, 'Primary state could not be saved');
      }
      if (operation.callCount > 0) return holdTransition(operation, 'Primary is in use');
      if (!operation.configured) {
        // Apply and checkpoint persistence may outlive the last idle observation.
        operation.phase = 'CheckingNodes';
        if (!(await validateTransition(operation))) return holdTransition(operation, 'Workspace availability unconfirmed');
        operation.phase = 'ConfiguringPrimary';
        if (operation.restarted) await camera.setDefaultSpeakerTrack();
        await configurePrimary(operation, operation.restarted || operation.retryRouting);
        operation.configured = true;
      }
      operation.phase = action === 'Combine' ? 'WaitingForPeripherals' : 'WaitingForRestoration';
      await displayMigration(operation);
      return advanceTransition(operation);
    } catch (error) {
      operation.retryRouting = true;
      return holdTransition(operation, 'Workspace change failed during ' + operation.phase);
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {string} reason Failure summary safe for display.
   * @returns {Promise<void>} Keep the checkpoint and offer read-only verification.
   */
  async function holdTransition(operation, reason) {
    console.error('DWS: ' + reason);
    return showNodeCheck(operation, false, reason);
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {string} reason Failure summary safe for display.
   * @returns {Promise<void>} Release only if no durable step requires reconciliation.
   */
  async function failTransition(operation, reason) {
    if (activeTransition !== operation) return;
    if (operation.step) return holdTransition(operation, reason);
    operation.phase = 'Failed';
    try {
      await reportWriteFailure(operation.request.target, reason);
    } finally {
      finishTransition(operation);
    }
  }

  // Require affirmative idle readings from the Primary and every participating Node.
  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<boolean>} True only for unchanged membership and fresh, affirmative idle evidence.
   */
  async function validateTransition(operation) {
    const { nodes, action, peripheralId } = operation.request;
    const revision = operation.activityRevision;
    // Overlap the first activity reads with the progress update after confirmation.
    const ready = operation.phase === 'PreparingNodes' && displayPhase(operation, READINESS, 0, 4);
    let results;
    try {
      results = await Promise.all([localActivity(), ...nodes.map(communication.nodeActivity)]);
    } finally {
      if (ready) await ready;
    }
    if (operation.callCount > 0 || revision !== operation.activityRevision) results[0] = 'busy';
    if (operation.request.previous !== DWS_CUR_STATE) {
      if (operation.progress) await clearProgress(operation);
      return false;
    }
    if (results.every(result => result === 'idle')) {
      operation.verifiedActivity = revision;
      return true;
    }

    const unknown = results.indexOf('unknown');
    const room = unknown > 0 ? 'Node ' + nodes[unknown - 1] : 'the Primary';
    if (operation.progress) await clearProgress(operation);
    await workspaceAlert({
      Duration: '15', PeripheralId: peripheralId,
      Title: unknown >= 0 ? 'Workspace Status Unavailable' : 'Selected Workspace(s) in Use',
      Text: (unknown >= 0 ? 'Could not verify activity on ' + room + '.' : 'One of the workspaces selected is currently in use.') +
        '<br>' + action + (['CheckingNodes', 'ConfiguringNodes', 'VerifyingPrimary'].includes(operation.phase) ? ' request pending.' : ' request cancelled.')
    }, 'DWS: Could not display workspace availability alert.');
    return false;
  }

  // Both standalone macros use this contract. Only complete, idle evidence authorizes writes.
  /**
   * @param {number|string} calls Active call count.
   * @param {object} presentation Current mode and local instances.
   * @returns {'idle'|'busy'|'unknown'} Missing or malformed data cannot authorize a change.
   */
  function activityState(calls, presentation) {
    if (!['number', 'string'].includes(typeof calls) || !/^\d+$/.test(String(calls)) ||
        !presentation || typeof presentation.Mode !== 'string' || !presentation.Mode.trim()) return 'unknown';
    const local = presentation.LocalInstance === undefined ? [] : [].concat(presentation.LocalInstance);
    if (local.some(item => !item || typeof item.SendingMode !== 'string' || !item.SendingMode.trim())) return 'unknown';
    return Number(calls) || presentation.Mode !== 'Off' || local.some(item => item.SendingMode !== 'Off') ? 'busy' : 'idle';
  }

  /**
   * @returns {Promise<'idle'|'busy'|'unknown'>} Failed reads yield unknown.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.SystemUnit.State.NumberOfActiveCalls/
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Conference.Presentation.Mode/
   * @roomosxapi https://roomos.cisco.com/xapi/Status.Conference.Presentation.LocalInstance.SendingMode/
   */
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

  // Apply the same captured membership to Primary routing and the Combined banner.
  /**
   * @param {Transition} operation Current lock owner.
   * @param {boolean} [recovering] Reconcile routing after restart or an earlier failure.
   * @returns {Promise<void>} Apply the captured membership while the transition owns the room.
   * @throws {Error} Room in use or required routing, delay or banner command failed.
   * @roomosxapi https://roomos.cisco.com/xapi/Configuration.Video.Input.Connector.InputSourceType/
   * @roomosxapi https://roomos.cisco.com/xapi/Configuration.Video.Input.Connector.Name/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Video.Graphics.Clear/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Video.Graphics.Text.Display/
   */
  async function configurePrimary(operation, recovering) {
    const { request } = operation;
    const splitting = request.action === 'Split';
    await configurationPhase(operation, 'Setting Audio and Video Configuration', 15);
    if (await localActivity() !== 'idle' || operation.callCount > 0) {
      throw new Error('Primary availability unconfirmed');
    }
    camera.resetCameraHistory();
    if (splitting) {
      await camera.selectPrimaryCamera();
      await audio.restoreMicrophones(true);
    }

    if (!splitting) await camera.reconcileCamera(request.target);
    if (recovering && !splitting) await audio.restoreMicrophones();
    await audio.routeHDMI(splitting ? 2 : 905);

    for (const node of request.nodes) {
      const input = xapi.Config.Video.Input.Connector[node + 1];
      if (DWS.OS_MODE === 'RoomOS') {
        await checkedResponse(input.InputSourceType.set(splitting ? 'other' : 'camera'));
      } else {
        await checkedResponse(input.Name.set(splitting ? 'Disabled: Input Reserved' : DWS['NODE' + node + '_ALIAS'] + ' Audience'));
      }
    }
    if (!(await audio.setPrimaryDelay(splitting ? 0 : DWS.PRIMARY_DELAY))) {
      throw new Error('Primary output delay failed');
    }

    if (DWS.OS_MODE === 'RoomOS') {
      if (splitting) {
        await checkedResponse(xapi.Command.Video.Graphics.Clear({ Target: 'LocalOutput' }));
      } else if (DWS.COMBINED_BANNER) {
        await displayCombinedBanner();
      }
    }
  }

  /**
   * @returns {Promise<void>} Restore the same local banner for every Combined membership.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.Video.Graphics.Text.Display/
   */
  async function displayCombinedBanner() {
    await checkedResponse(xapi.Command.Video.Graphics.Text.Display({
      Duration: 0, Target: 'LocalOutput', Text: 'This workspace is operating in combined mode.'
    }));
  }

  //===============================//
  //  WORKSPACE PROGRESS          //
  //===============================//
  /**
   * Require two consecutive observations. Missing evidence resets progress.
   * @param {Transition} operation Current transition, including its polling timer.
   * @returns {Promise<void>} Complete, schedule a fresh poll or pause either direction for recovery.
   */
  async function advanceTransition(operation) {
    if (operation !== activeTransition) return;
    const ready = await peripherals.pollMigration(operation) && await destinationReady(operation);
    if (ready && operation.stable) return finishMigration(operation);
    return scheduleMigration(operation, ready);
  }

  // A late loss during audio setup or final validation uses the original deadline too.
  async function scheduleMigration(operation, ready) {
    operation.stable = ready;
    const remaining = profile(operation).pause - (Date.now() - operation.started);
    if (!ready && (remaining <= 0 || operation.restorationPaused)) {
      operation.restorationPaused = true;
      return showNodeCheck(operation, false);
    }
    await displayMigration(operation);
    // Confirm a complete inventory sooner. A missing device resumes normal polling.
    const delay = ready ? MIGRATION_CONFIRM_MS : MIGRATION_POLL_MS;
    operation.timer = setTimeout(() => advanceTransition(operation), ready ? delay : Math.min(delay, remaining));
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<boolean>} Confirm HDMI ownership, inputs, delay, microphones and camera without writes.
   * @throws {Error} Required readback unavailable.
   */
  async function verifyPrimaryRouting(operation) {
    const { action, nodes } = operation.request;
    const split = action === 'Split';
    const [outputs, delay, inputs] = await Promise.all([
      audio.readRoutedOutputs(split),
      audio.delayVerified(split ? 0 : DWS.PRIMARY_DELAY),
      Promise.all(nodes.map(async node => {
        const input = xapi.Config.Video.Input.Connector[node + 1];
        if (DWS.OS_MODE === 'RoomOS') {
          return String(await input.InputSourceType.get()).toLowerCase() === (split ? 'other' : 'camera');
        }
        return await input.Name.get() === (split ? 'Disabled: Input Reserved' : DWS['NODE' + node + '_ALIAS'] + ' Audience');
      }))
    ]);
    if (!outputs || !delay || !inputs.every(Boolean)) return false;
    operation.missingPresenter = false;
    if (!(await audio.verifyMicrophoneRouting(operation, split, outputs))) return false;
    // A camera event during any final read invalidates the observation, even
    // if a subsequent isolation command already corrected the source.
    return camera.verifyPendingSource();
  }

  /**
   * @param {Transition} operation Current transition with staged controls.
   * @param {boolean} combining Whether the target is Combined Operation.
   * @returns {Promise<boolean|undefined>} Routing result or undefined while verification is pending.
   */
  async function readyToCommit(operation, combining) {
    // Waiting for devices or UI writes can outlive the original evidence.
    // Every path, including Continue, must prove the same operation again.
    operation.phase = 'CheckingNodes';
    if (await observeOperation(operation) !== 'target') return holdTransition(operation, 'Switch VLANs unconfirmed');
    if (operation.tickets.some(ticket => ticket.result !== 'Applied')) return showNodeCheck(operation, false);
    if (!(await validateTransition(operation))) return holdTransition(operation, 'Workspace availability unconfirmed');
    if (!(await peripherals.checkMigration(operation)) || !(await destinationReady(operation))) {
      operation.phase = combining ? 'WaitingForPeripherals' : 'WaitingForRestoration';
      if (operation.controlsStaged) await pendingControls(operation);
      return scheduleMigration(operation, false);
    }
    await milestone(operation, 96);
    operation.phase = 'VerifyingPrimary';
    operation.cameraChanged = false;
    return verifyPrimaryRouting(operation).catch(() => false);
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {number} [previous] Previously verified camera revision.
   * @returns {Promise<{revision:number|undefined,current:Function}>} Check isolation again when the earlier revision expired.
   */
  async function completionCamera(operation, previous) {
    const revision = operation.cameraRevision;
    const verified = previous === revision || await camera.guardPendingCamera(operation);
    return {
      revision,
      current: () => verified && operation === activeTransition && revision === operation.cameraRevision
    };
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Attempt to restore the Primary checkpoint and keep recovery locked.
   */
  async function holdUnverifiedCamera(operation) {
    // Retain the applied Node receipts and replace staged controls with Check Again.
    if (!(await checkpoint(operation, 'Primary'))) return holdTransition(operation, 'Could not restore the Primary checkpoint');
    return holdTransition(operation, 'Primary camera unconfirmed');
  }

  /**
   * The last idle evidence belongs only to this operation and activity revision.
   * @param {Transition} operation Current lock owner.
   * @returns {boolean} Whether the last confirmed idle observation is still current.
   */
  function completionIdle(operation) {
    return operation === activeTransition && !(operation.callCount > 0) &&
      operation.verifiedActivity === operation.activityRevision;
  }

  /**
   * Refresh each participant at a persistence boundary. Read local activity last.
   * The caller must use the two predicates synchronously before acting.
   * @param {Transition} operation Current lock owner.
   * @param {number} [revision] Earlier isolation revision.
   * @returns {Promise<{camera:object,idle:Function}>} Recheck both predicates immediately before the next write.
   */
  async function completionEvidence(operation, revision) {
    const camera = await completionCamera(operation, revision);
    const nodes = await Promise.all(operation.request.nodes.map(communication.nodeActivity));
    const idle = nodes.every(state => state === 'idle') && await localActivity() === 'idle';
    return { camera, idle: () => idle && completionIdle(operation) };
  }

  /**
   * Preserve the staged target for a panel-only retry after interrupted completion.
   * @param {Transition} operation Current lock owner.
   * @param {Checkpoint} finalizing Staged Primary target.
   * @param {string} [reason] Cause of the interruption.
   * @returns {Promise<void>} Offer a panel-only retry without repeating routing.
   */
  function pauseReveal(operation, finalizing, reason = 'Workspace availability unconfirmed') {
    operation.controlsRepair = finalizing;
    return offerControlsRepair(operation, reason);
  }

  /**
   * Recheck migration after audio setup and stage controls before committing.
   * @param {Transition} operation Current transition.
   * @returns {Promise<void>} Leave the operation locked when evidence is incomplete.
   */
  async function finishMigration(operation) {
    const combining = operation.request.action === 'Combine';
    try {
      await milestone(operation, 92);
      if (combining) {
        operation.phase = 'ConfiguringAudio';
        let audioReady = false;
        try {
          await audio.prepareMonitoring(operation.request.target);
          audioReady = true;
        } catch (error) {
          console.warn('DWS: Audio setup failed. Rechecking peripherals.');
        }
        // A microphone lost during setup can also cause SAM to reject its configuration.
        if (!(await peripherals.pollMigration(operation))) {
          operation.phase = 'WaitingForPeripherals';
          return scheduleMigration(operation, false);
        }
        if (!audioReady) return failTransition(operation, 'Workspace change failed during ' + operation.phase);
      }
      operation.phase = 'Completing';
      await milestone(operation, 94);
      // Validate the new widgets without advertising an uncommitted workspace.
      operation.controlsStaged = true;
      await ui.writeWorkspaceControls(operation.request.target, true);
      const routed = await readyToCommit(operation, combining);
      if (operation.phase !== 'VerifyingPrimary') return;
      // Peripheral and routing reads can outlast the earlier activity snapshot.
      // Keep camera event invalidation armed through the final remote reads.
      if (routed && !operation.cameraChanged) await milestone(operation, 98);
      if (routed && !operation.cameraChanged && !(await validateTransition(operation))) {
        return holdTransition(operation, 'Workspace availability unconfirmed');
      }
      if (!routed || operation.cameraChanged) {
        operation.configured = false;
        operation.retryRouting = true;
        operation.restorationPaused = false;
        return holdTransition(operation, 'Primary routing unconfirmed');
      }
      if (!completionIdle(operation)) {
        return holdTransition(operation, 'Primary is in use');
      }
      operation.phase = 'Completing';
      const revision = operation.cameraRevision;
      // The target must survive a reboot before reveal, but the same save
      // must still carry the authorized recovery record until reveal is verified.
      const finalizing = { ...recoveryRecord(operation, 'Primary'), finalizing: true };
      if (!(await storage.setPrimaryState(operation.request.target, finalizing)).ok) {
        return holdTransition(operation, 'Could not save the completed workspace');
      }
      // A second source event can supersede even the corrective read after Save.
      const staged = await completionEvidence(operation, revision);
      if (!staged.camera.current()) {
        return holdUnverifiedCamera(operation);
      }
      if (!staged.idle()) return pauseReveal(operation, finalizing);
      try {
        await ui.updatePanel({ PanelId: 'dws_controls', Location: 'ControlPanel' });
      } catch (error) {
        // The target is staged. Keep its checkpoint until the panel is verified.
        try {
          await ui.writeWorkspaceControls(operation.request.target);
        } catch (repair) {
          return pauseReveal(operation, finalizing, 'Could not restore Room Controls');
        }
      }
      return await finishReveal(operation, finalizing, staged.camera.revision);
    } catch (error) {
      await failTransition(operation, 'Workspace change failed during ' + operation.phase);
    }
  }

  /**
   * Restore only the Retry Controls button when both recovery surfaces were lost.
   * The user still authorizes the destination panel and final state save.
   * @param {Transition} operation Current lock owner.
   * @param {number} [delay] Retry delay in milliseconds, doubling to 30000.
   * @returns {Promise<void>} Restore access or schedule the next attempt while still locked.
   */
  async function restoreRepairAccess(operation, delay = 3000) {
    if (operation !== activeTransition || operation.phase !== 'AwaitingControls' ||
        operation.checkId || !operation.controlsStaged) return;
    operation.phase = 'RestoringControls';
    await pendingControls(operation);
    operation.phase = 'AwaitingControls';
    if (operation.controlsStaged) {
      operation.timer = setTimeout(() => restoreRepairAccess(operation, Math.min(delay * 2, 30000)), delay);
    }
  }

  /**
   * Keep the staged operation locked and issue one fresh repair prompt. No routing changes.
   * @param {Transition} operation Current lock owner.
   * @param {string} [reason] Cause of the interruption.
   * @returns {Promise<void>} Retire failed prompt IDs and preserve access to repair.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Display/
   */
  async function offerControlsRepair(operation, reason = 'Could not restore Room Controls') {
    clearTimeout(operation.timer);
    operation.phase = 'OfferingControls';
    operation.checkId = undefined;
    await clearProgress(operation);
    await pendingControls(operation);
    const checkId = 'controls_' + operation.request.id + '_' + (++transitionSequence);
    operation.checkId = checkId;
    operation.phase = 'AwaitingControls';
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Prompt.Display({
        ...(operation.request.action === 'Combine' && operation.request.peripheralId ?
          { PeripheralId: operation.request.peripheralId } : {}),
        FeedbackId: checkId, Duration: 0, Title: operation.request.action + ' Pending',
        Text: reason, 'Option.1': 'Retry Controls'
      }));
    } catch (error) {
      if (operation !== activeTransition || operation.phase !== 'AwaitingControls' || operation.checkId !== checkId) return;
      operation.checkId = undefined;
      await reportWriteFailure(operation.request.action, reason);
      await restoreRepairAccess(operation);
    }
  }

  // A failed reveal left the target staged. Refresh the evidence without
  // reconfiguring routing, restarting meters or repeating Node delivery.
  /**
   * Recheck membership, routing and idle evidence before replacing Room Controls. Never send Apply.
   * @param {Transition} operation Current transition.
   * @returns {Promise<void>} Leave the operation locked when evidence is incomplete.
   */
  async function retryControls(operation) {
    operation.phase = 'CheckingNodes';
    operation.checkId = undefined;
    const revision = operation.cameraRevision;
    try {
      if (await observeOperation(operation) !== 'target' ||
          operation.tickets.some(ticket => ticket.result !== 'Applied') ||
          !(await peripherals.verifyStagedMigration(operation)) || !(await destinationReady(operation)) ||
          !(await verifyPrimaryRouting(operation)) ||
          !(await validateTransition(operation)) || revision !== operation.cameraRevision ||
          !completionIdle(operation)) {
        return offerControlsRepair(operation, 'Workspace verification pending');
      }
      operation.phase = 'Completing';
      operation.controlsStaged = true;
      await ui.writeWorkspaceControls(operation.request.target);
    } catch (error) {
      return offerControlsRepair(operation);
    }
    if (!completionIdle(operation)) {
      return offerControlsRepair(operation, 'Workspace verification pending');
    }
    return finishReveal(operation, operation.controlsRepair, revision);
  }

  /**
   * Commit the staged target only while verification holds. Reset selection only
   * after Split is durable and visible, including on a successful controls retry.
   * @param {Transition} operation Current transition.
   * @param {Checkpoint} finalizing Recovery checkpoint to restore on interruption.
   * @param {number} [revision] Camera revision verified before reveal.
   * @returns {Promise<void>} Leave the workspace locked if completion cannot be confirmed.
   */
  async function finishReveal(operation, finalizing, revision) {
    // Keep the same prompt through the last save, including after a controls retry.
    await milestone(operation, 99);
    if (!(await destinationReady(operation))) return pauseReveal(operation, finalizing, 'Peripheral connections unconfirmed');
    // A panel repair or prompt update can outlive the post-save check.
    const revealed = await completionEvidence(operation, revision);
    if (!revealed.camera.current()) {
      if (operation.controlsRepair) return offerControlsRepair(operation, 'Primary camera unconfirmed');
      return holdUnverifiedCamera(operation);
    }
    if (!revealed.idle()) return pauseReveal(operation, finalizing);
    // Retain the receipts even in the completed record. A late source
    // change and a failed repair save must not destroy the last evidence.
    if (!(await storage.setPrimaryState(operation.request.target, undefined, finalizing)).ok) {
      if (operation.controlsRepair) return offerControlsRepair(operation, 'Could not save the completed workspace');
      return holdTransition(operation, 'Could not save the completed workspace');
    }
    // Saving is asynchronous. If the room became occupied, restore the
    // staged checkpoint before offering another panel-only attempt.
    const committed = await completionEvidence(operation, revealed.camera.revision);
    const cameraReady = committed.camera.current();
    if (!cameraReady && !operation.controlsRepair) return holdUnverifiedCamera(operation);
    if (!cameraReady || !committed.idle()) {
      const restored = await storage.setPrimaryState(operation.request.target, finalizing);
      const reason = cameraReady ? 'Workspace availability unconfirmed' : 'Primary camera unconfirmed';
      return pauseReveal(operation, finalizing, restored.ok ? reason : 'Could not restore the Primary checkpoint');
    }
    operation.controlsRepair = undefined;
    workspaceRevision++;
    DWS_CUR_STATE = operation.request.target;
    if (DWS_CUR_STATE === 'Split') {
      DWS_COMBINE_NODE1 = 'off';
      DWS_COMBINE_NODE2 = 'off';
    }
    operation.controlsStaged = false;
    const message = 'Operation Completed Successfully';
    if (operation.progress) console.log('DWS: ' + operation.request.action + ' verification elapsed ms ' +
      Math.max(0, Date.now() - operation.progress.start));
    await stopProgress(operation);
    // A late Cleared event from an earlier phase must not dismiss the final OSD.
    const controllerId = 'complete_' + operation.request.id;
    const display = writeProgress(operation, 'OSD', message, 100);
    completionPrompt = { controllerId, osdId: operation.request.progressId, display };
    await Promise.all([display, writeProgress(operation, 'Controller', message, 100, controllerId)]);
    if (operation.missingPresenter) console.warn('DWS: Split completed without the stationary presenter microphone.');
    else console.log('DWS: Operation completed successfully!');
    finishTransition(operation);
  }

  /**
   * @param {object} options RoomOS alert parameters.
   * @param {string} warning Log message on command failure.
   * @returns {Promise<boolean>} Whether RoomOS accepted the alert.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Alert.Display/
   */
  async function workspaceAlert(options, warning) {
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Alert.Display(options));
      return true;
    } catch (error) {
      console.warn(warning);
      return false;
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {string} Target Room display or controller.
   * @param {string} Text Actual step or verified result.
   * @param {number} percent Estimated progress, or 100 after commit.
   * @param {string} [FeedbackId] Separate dismissal ID for the final Controller prompt.
   * @returns {Promise<void>} Keep each surface independent on display failure.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Display/
   */
  async function writeProgress(operation, Target, Text, percent, FeedbackId = operation.request.progressId) {
    const prompt = {
      Target, Duration: percent === 100 ? 30 : 0, FeedbackId,
      Title: operation.request.action === 'Combine' ? 'Combining Rooms' : 'Splitting Rooms',
      Text
    };
    if (Target === 'OSD') prompt['Option.1'] = percent + '% Complete';
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Prompt.Display(prompt));
    } catch (error) {
      console.warn('DWS: Failed to display workspace progress.');
      if (percent === 100) await clearPromptTarget(operation.request.progressId, Target);
    }
  }

  /**
   * @param {string} FeedbackId Progress prompt for this operation only.
   * @param {string} Target Room display or controller.
   * @returns {Promise<void>} Clear only the matching progress message.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Prompt.Clear/
   */
  async function clearPromptTarget(FeedbackId, Target) {
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Prompt.Clear({ Target, FeedbackId }));
    } catch (error) {
      console.warn('DWS: Could not clear workspace progress.');
    }
  }

  /**
   * A returning Navigator and a paused Primary prompt do not mean Split has finished.
   * @param {Transition} operation Split with issued or recovered Apply tokens.
   */
  function startSplitNotices(operation) {
    if (operation.request.action !== 'Split' || operation.noticeTimer !== undefined) return;
    operation.noticeTimer = setInterval(() => {
      if (activeTransition === operation) updateSplitNotices(operation, 'KeepSplitNotice');
    }, 30000);
  }

  /**
   * @param {Transition} operation Owner of the exact Node Apply tokens.
   * @param {'KeepSplitNotice'|'ClearSplitNotice'} command Display lifetime only, independent of routing.
   */
  function updateSplitNotices(operation, command) {
    for (const ticket of operation.tickets) {
      const action = command === 'ClearSplitNotice' ? 'cleanup' : 'renewal';
      const warn = () => console.warn('DWS: Could not confirm Split notice ' + action + ' on Node ' + ticket.node);
      communication.sendMessage(ticket.node, 'DWS4:' + command + ':' + ticket.token)
        .then(result => { if (!result.ok) warn(); }, warn);
    }
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @returns {Promise<void>} Drain any outstanding update before replacing the prompt.
   */
  async function stopProgress(operation) {
    const progress = operation.progress;
    if (!progress) return;
    operation.progress = undefined;
    clearInterval(progress.timer);
    await progress.pending;
  }

  /**
   * @param {Transition} operation Interrupted transition.
   * @returns {Promise<void>} Retire progress before offering recovery or displaying an error.
   */
  async function clearProgress(operation) {
    await stopProgress(operation);
    await Promise.all(['OSD', 'Controller'].map(target => clearPromptTarget(operation.request.progressId, target)));
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {'phase'|'response'|'timer'} reason Only phase changes update the Navigator.
   * @returns {Promise<void>} Skip redundant timer ticks and serialize prompt writes.
   */
  async function refreshProgress(operation, reason) {
    const progress = operation.progress;
    if (!progress || activeTransition !== operation) return;
    const force = reason !== 'timer' || progress.floor > progress.percent;
    while (progress.pending) {
      if (!force) return;
      await progress.pending;
      if (operation.progress !== progress) return;
    }
    const elapsed = Math.max(0, Date.now() - progress.start);
    const estimate = progress.floor + Math.floor(elapsed * (progress.ceiling - progress.floor) / progress.budget);
    const percent = Math.max(progress.percent, Math.min(progress.ceiling, estimate));
    if (!force && percent === progress.percent) return;
    operation.percent = progress.percent = percent;
    const targets = reason === 'phase' ? ['OSD', 'Controller'] : ['OSD'];
    progress.pending = Promise.all(targets.map(target =>
      writeProgress(operation, target, progress.text, percent)));
    await progress.pending;
    progress.pending = undefined;
  }

  /**
   * @param {Transition} operation Current lock owner.
   * @param {string} text Description of the actual step.
   * @param {number} floor Starting percentage.
   * @param {number} ceiling Maximum estimate until the next step.
   * @param {number} [budget] Estimated phase duration in milliseconds.
   * @returns {Promise<void>} Update both surfaces independently of the polling timer.
   */
  function displayPhase(operation, text, floor, ceiling, budget = 5000) {
    if (!operation.progress) {
      const progress = { percent: operation.percent || 0 };
      operation.progress = progress;
      progress.timer = setInterval(() => {
        if (operation.progress === progress) return refreshProgress(operation, 'timer');
      }, 1000);
    }
    const progress = operation.progress;
    const changed = progress.text !== text;
    if (changed) {
      if (progress.text) console.log('DWS: ' + operation.request.action + ' ' + progress.text +
        ' elapsed ms ' + Math.max(0, Date.now() - progress.start));
      progress.start = Date.now();
    }
    progress.budget = budget;
    progress.text = text;
    progress.floor = floor;
    progress.ceiling = ceiling;
    return refreshProgress(operation, changed ? 'phase' : 'timer');
  }

  function configurationPhase(operation, text, base) {
    const floor = base + (needsBoot(operation) ? 5 : 0);
    return displayPhase(operation, text, floor, floor + 4);
  }

  function milestone(operation, percent) {
    return displayPhase(operation, VERIFYING, percent, percent, 10000);
  }

  /**
   * @param {Transition} operation Transition with recent inventory observations.
   * @returns {Promise<void>} Restore the accessory label if validation loses a device.
   */
  function displayMigration(operation) {
    if (operation.stable) return milestone(operation, 90);
    const text = operation.request.action === 'Combine' ? 'Migrating Peripherals' : 'Restoring Peripherals';
    return displayPhase(operation, text, needsBoot(operation) ? 25 : 20, 89, profile(operation).migration);
  }

  /**
   * @param {string} state Requested operation or recovery.
   * @param {string} reason Failure summary safe for display.
   * @returns {Promise<boolean>} Always false, even when the warning cannot be displayed.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Message.Alert.Display/
   */
  async function reportWriteFailure(state, reason) {
    if (activeTransition && activeTransition.progress) await clearProgress(activeTransition);
    console.error('DWS: Failed to apply ' + state + ': ' + reason);
    try {
      await checkedResponse(xapi.Command.UserInterface.Message.Alert.Display({
        Duration: 30, Title: 'Workspace Change Incomplete',
        Text: reason + '. Check the switch and codecs before continuing.'
      }));
    } catch (error) {
      console.error('DWS: Failed to display workspace change alert.');
    }
    return false;
  }

  return {
    get state() { return DWS_CUR_STATE; },
    get transition() { return activeTransition; },
    get revision() { return workspaceRevision; },
    displayCombinedBanner, participatingNodes, selectNode, requestTransition, handlePendingWidget,
    clearPrompt, respondToPrompt, lockRecovery, lockLastPrimary, recoverWorkspace,
    noteActivity, deferCall
  };
}
