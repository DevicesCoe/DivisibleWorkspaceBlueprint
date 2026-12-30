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
 * Primary camera isolation and tracking for the Divisible Workspace Blueprint.
 * createCamera owns presenter discovery, selection revisions and tracking retries.
 * Core owns listener registration and call lifetimes. Workspace owns the transition lock.
 * @module DWS_Camera
 */

/**
 * @typedef {object} CameraSelection
 * @property {string} mode Requested view.
 * @property {object} event Originating panel or widget event.
 * @property {number} revision Presenter revision at selection time.
 */

/**
 * @typedef {object} Fallback
 * @property {Function} current Whether this correction still owns input 1.
 * @property {string} phase Selecting, Waiting or Busy.
 */

/**
 * @param {object} options Primary dependencies.
 * @param {object} options.xapi RoomOS interface.
 * @param {object} options.config Live configuration.
 * @param {Function} options.checkedResponse Reject explicit command errors.
 * @param {Function} options.verifyReadback Retry observations only.
 * @param {Function} options.startupAlert Display missing Presenter Track guidance.
 * @param {Function} options.currentCall Check the Core call generation and isolation gate.
 * @param {Function} options.participatingNodes Resolve membership for the supplied state.
 * @param {Function} options.sendControl Retry a Node command using the original session.
 * @param {Function} options.sendToCombinedNodes Deliver to the current membership.
 * @param {number} options.attempts Maximum deliveries per Node.
 * @param {Function} options.displayCameraMode Publish verified controls.
 * @param {Function} options.callControlId Scope feedback to the current call.
 * @param {Function} options.acceptsActivity Check live microphone routing.
 * @param {object} options.room Live state, revision and transition owning isolation evidence.
 * @param {object} options.calls Live call identity, setup, pause and resume operations.
 * @returns {object} Camera operations for Core and the SAM activity callback.
 */
export function createCamera({ xapi, config: DWS, checkedResponse, verifyReadback, startupAlert,
  currentCall, participatingNodes, sendControl, sendToCombinedNodes, attempts: HTTP_ATTEMPTS,
  displayCameraMode, callControlId, acceptsActivity, room, calls }) {
  /** @type {string} Current call override, reset from the installation default. */
  let DWS_AUTOMODE_STATE = DWS.AUTOMODE_DEFAULT;
  /** @type {number} Last audience composition time in milliseconds. */
  let DWS_DROP_AUDIENCE = 0;
  /** @type {number|undefined} Verified connector outside all reserved audience inputs. */
  let DWS_PRESENTER_CAM_ID;
  /** @type {string} Latest Presenter Track detection. */
  let DWS_PRESENTER_DETECTED = 'False';
  /** @type {number|undefined} Camera hold start in milliseconds. */
  let DWS_HOLD_TIME;
  /** @type {number|string|undefined} Last automated source or Composed. */
  let DWS_CUR_CAMERA;
  /** Input 1 notifications invalidate stale negative readbacks during recovery. */
  let inputOneRevision = 0;
  // Camera selection, tracking and voice activity
  /** @type {number} Invalidates pending views and tracking synchronously. */
  let cameraGeneration = 0;
  /** @type {Set<number>} Selection timers cancelled by resetCameraHistory. */
  const trackingRetries = new Set();
  /** @type {string|undefined} Verified mode, unknown after failed selection. */
  let cameraMode = isAutomatic() ? 'auto' : 'manual';
  /** Source verified by the current selection before its tracking work completes. */
  let cameraSelection;
  /** @type {object|undefined} Most recent presenter discovery attempt. */
  let presenterRead;
  /** Every availability or connector event invalidates earlier presenter compositions. */
  let presenterRevision = 0;
  /** Connector and discovery evidence owned by the verified Rooms and Presenter view. */
  let compositionPresenter;

  /**
   * @returns {Promise<void>} Subscribe once for the runtime and read current Presenter Track status.
   * @roomosxapi [Status.Video.Input.MainVideoSource](https://roomos.cisco.com/xapi/Status.Video.Input.MainVideoSource/)
   * @roomosxapi [Status.Cameras.PresenterTrack.Availability](https://roomos.cisco.com/xapi/Status.Cameras.PresenterTrack.Availability/)
   * @roomosxapi [Status.Cameras.PresenterTrack.PresenterDetected](https://roomos.cisco.com/xapi/Status.Cameras.PresenterTrack.PresenterDetected/)
   * @roomosxapi [Config.Cameras.PresenterTrack.Connector](https://roomos.cisco.com/xapi/Config.Cameras.PresenterTrack.Connector/)
   */
  async function registerCameraListeners() {
    xapi.Status.Video.Input.MainVideoSource.on(guardManualSource);
    const presenter = xapi.Status.Cameras.PresenterTrack;
    /** @returns {Promise<void>} Invalidate first, then reconcile the latest presenter evidence. */
    const changed = async () => {
      const revision = ++presenterRevision;
      const generation = cameraGeneration;
      // The previous presenter is no longer verified while its replacement is read.
      DWS_PRESENTER_CAM_ID = undefined;
      if (room.transition) {
        room.transition.cameraRevision = (room.transition.cameraRevision || 0) + 1;
        if (room.transition.phase === 'VerifyingPrimary') room.transition.cameraChanged = true;
      }
      await refreshPresenter();
      if (room.transition) return guardPendingCamera(room.transition);
      if (revision !== presenterRevision || generation !== cameraGeneration ||
          cameraSelection || correctingSource || pendingFallback || cameraMode !== 'randp') return;
      if (compositionPresenter && compositionPresenter.connector === DWS_PRESENTER_CAM_ID) {
        compositionPresenter.revision = revision;
        return;
      }
      const call = calls.generation;
      const sequence = isolationSequence;
      if (currentCall(call)) await fallbackToInputOne(() => currentCall(call) && sequence === isolationSequence);
    };
    presenter.Availability.on(changed);
    xapi.Config.Cameras.PresenterTrack.Connector.on(changed);
    presenter.PresenterDetected.on(value => {
      DWS_PRESENTER_DETECTED = DWS_PRESENTER_CAM_ID && String(value) === 'True' ? 'True' : 'False';
    });
    if (!(await refreshPresenter())) {
      await startupAlert('Action Required',
        'Please configure Presenter Track to enable presenter camera automation when in combined mode.');
    }
  }

  /** @returns {void} Retire prior selections and restore the configured mode for the next call. */
  function resetCallCamera() {
    resetCameraHistory();
    compositionPresenter = undefined;
    DWS_AUTOMODE_STATE = DWS.AUTOMODE_DEFAULT;
    cameraMode = isAutomatic() ? 'auto' : 'manual';
  }

  /**
   * Accept only scalar connector IDs from configuration and status reads.
   * @param {*} value
   * @returns {number|undefined} Connector 1 through 15 or no usable scalar.
   */
  function cameraConnector(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return;
    if (/^(?:[1-9]|1[0-5])$/.test(String(value))) return Number(value);
  }

  /**
   * @param {*} value
   * @param {string} workspace
   * @returns {boolean} Whether the source can belong to the supplied membership.
   */
  function validCameraSource(value, workspace) {
    const nodes = participatingNodes(workspace);
    const reserved = DWS.NWAY === 'Three Way' ? 3 : 2;
    // An inherited composition does not identify its individual inputs.
    if (value === 'Composed') return nodes.length === reserved - 1;
    const id = cameraConnector(value);
    return id === 1 || id > reserved || nodes.includes(id - 1);
  }

  /**
   * @param {string} workspace
   * @returns {Promise<void>} Replace an unverified inherited source with input 1.
   * @throws {Error} Source status or correction unconfirmed.
   */
  async function reconcileCamera(workspace) {
    const source = xapi.Status.Video.Input.MainVideoSource;
    if (validCameraSource(await source.get(), workspace)) return;
    await selectPrimaryCamera();
    if (cameraConnector(await source.get()) !== 1) throw new Error('Workspace camera unconfirmed');
  }

  /**
   * @param {*} value
   * @returns {boolean} Whether this is input 1 or the verified Primary presenter.
   */
  function pendingCameraAllowed(value) {
    const id = cameraConnector(value);
    return id === 1 || (id !== undefined && id === DWS_PRESENTER_CAM_ID);
  }

  // Camera isolation runs independently of Check Again and the operation lock.
  // A saved checkpoint can outlive the room membership it describes.
  /**
   * @param {object} operation
   * @returns {Promise<boolean>} Confirm isolation for this operation or warn after three attempts.
   */
  async function guardPendingCamera(operation) {
    const source = xapi.Status.Video.Input.MainVideoSource;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // A read started during panel reveal can finish after the lock is released.
        // Re-read against the new owner before deciding whether to correct it.
        const owner = room.transition;
        let value;
        try { value = await source.get(); }
        catch (error) { value = ''; }
        if (owner !== room.transition) continue;
        if (!owner && validCameraSource(value, room.state)) return false;
        if (pendingCameraAllowed(value)) return owner === operation;
        try { await selectPrimaryCamera(); }
        catch (error) { console.warn('DWS: Verifying Primary camera correction.'); }
        if (cameraConnector(await source.get()) === 1) return room.transition === operation;
      } catch (error) {
        // Recheck after a lost acknowledgement or temporary status failure.
      }
    }
    if (operation === room.transition) operation.cameraRevision = (operation.cameraRevision || 0) + 1;
    console.error('DWS: Could not verify the Primary camera during a workspace change.');
    await xapi.Command.UserInterface.Message.Alert.Display({
      Title: 'Camera Mode', Text: 'Primary camera unconfirmed. Check the video source.', Duration: 15
    }).catch(() => console.warn('DWS: Could not display camera warning.'));
    return false;
  }

  /** Each new independent camera event supersedes previous isolation work. */
  let isolationSequence = 0;
  /** Connector whose correction must transfer to a pending workspace request. */
  let correctingSource;
  /** Only a waiting fallback can start a read. Verification and tracking are both busy. */
  const fallbackPhase = Object.freeze({ selecting: 'Selecting', waiting: 'Waiting', busy: 'Busy' });
  /** Owns the final fixed-view correction until input 1 is verified or superseded. */
  let pendingFallback;
  /** A live source check that must transfer to a workspace request even after hangup. */
  let fallbackInspection;
  /** A second malformed event invalidates the in-flight fixed composition check. */
  let fixedRepair;

  // The native input selector can expose a reserved connector even when
  // the corresponding Node is independent of the current workspace.
  /**
   * Route source events to the pending workspace, paused setup or independent-room guard.
   * @param {*} value
   * @returns {Promise<void>} Correct an independent source under the latest isolation owner.
   */
  async function guardManualSource(value) {
    const id = cameraConnector(value);
    const malformed = id === undefined && value !== 'Composed';
    // Keep a truthy recheck marker even for a missing or empty notification.
    const reported = malformed ? 'Unknown' : value;
    if (id === 1) inputOneRevision++;
    if (room.transition) {
      if (id !== 1) room.transition.cameraRevision = (room.transition.cameraRevision || 0) + 1;
      if (room.transition.phase === 'VerifyingPrimary') room.transition.cameraChanged = true;
      if (id !== 1) {
        if (!validCameraSource(value, room.state)) room.transition.interruptedSource = reported;
        return guardPendingCamera(room.transition);
      }
      return;
    }
    if (fixedRepair && fixedRepair.current()) {
      // Keep one command owner. A scalar can invalidate a pending read,
      // while malformed feedback invalidates the entire repair.
      if (malformed) fixedRepair.interrupted = true;
      else if (id !== undefined) fixedRepair.revision++;
      return;
    }
    if (calls.paused && id === 1) return calls.resume();
    if (pendingFallback && id === 1) return verifyFallback(pendingFallback);
    if (!malformed && (value === 'Composed' || validCameraSource(value, room.state))) return;
    const reportedGeneration = cameraGeneration;
    // Inspect the live source before displacing a fallback. New selections and
    // hangup can replace the owner without starting a new isolation sequence.
    while (pendingFallback) {
      const inspection = { reported, fallback: pendingFallback, sequence: isolationSequence };
      fallbackInspection = inspection;
      let live;
      try { live = await xapi.Status.Video.Input.MainVideoSource.get(); }
      catch (error) { console.warn('DWS: Could not verify the reported camera.'); }
      if (inspection !== fallbackInspection) return;
      fallbackInspection = undefined;
      if (room.transition || inspection.sequence !== isolationSequence) return;
      if (inspection.fallback !== pendingFallback) continue;
      if (validCameraSource(live, room.state)) return;
      // The in-flight input 1 command owns its readback. An ambiguous
      // notification alone is never a reason to send it again.
      if (malformed && (pendingFallback.phase === fallbackPhase.selecting || cameraConnector(live) === undefined)) return;
      break;
    }
    // Only a newer isolation check can take over from this one. Changing the
    // requested view does not prove the previous source has been removed.
    const resumeFallback = pendingFallback && pendingFallback.current();
    const sequence = ++isolationSequence;
    correctingSource = reported;
    try {
      if (resumeFallback) {
        // Retire any delayed tracking work before the replacement correction.
        resetCameraHistory();
        await fallbackToInputOne(() => sequence === isolationSequence && !room.transition);
      } else {
        await correctManualSource(sequence, reportedGeneration);
      }
    } finally {
      if (sequence === isolationSequence) correctingSource = undefined;
    }
  }

  /**
   * Attempt a source change. Callers must verify the live source even after command rejection.
   * @param {object} selection
   * @returns {Promise<void>} Attempt selection without assuming the outcome.
   * @roomosxapi [Command.Video.Input.SetMainVideoSource](https://roomos.cisco.com/xapi/Command.Video.Input.SetMainVideoSource/)
   */
  async function requestCorrection(selection) {
    try {
      await checkedResponse(xapi.Command.Video.Input.SetMainVideoSource(selection));
    } catch (error) {
      // A missing acknowledgement does not settle which source is active.
      console.warn('DWS: Checking camera correction.');
    }
  }

  /**
   * A correction or rollback must use the presenter verified for the selected view.
   * @returns {boolean} Whether the selected presenter is still verified.
   */
  function compositionPresenterCurrent() {
    return compositionPresenter && compositionPresenter.revision === presenterRevision &&
      compositionPresenter.connector === DWS_PRESENTER_CAM_ID;
  }

  /**
   * Correct a reserved input only while this isolation sequence owns the correction.
   * @param {number} sequence
   * @param {number} reportedGeneration
   * @returns {Promise<void>} Verify, repair or warn while this event still owns isolation.
   */
  async function correctManualSource(sequence, reportedGeneration) {
    const current = () => sequence === isolationSequence && !room.transition;
    const source = xapi.Status.Video.Input.MainVideoSource;
    let owner = cameraGeneration;
    const lostPresenter = () => cameraMode === 'randp' && !compositionPresenterCurrent();
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
      if (!current()) return;
      // A new selection owns its own discovery evidence. Still check isolation
      // against a fresh source instead of trusting the previous mode's read.
      owner = cameraGeneration;
      try {
        let observed;
        try {
          observed = await source.get();
        } catch (error) {
          // The independent input event still warrants a correction when
          // RoomOS cannot provide a fresh source observation.
          if (owner !== cameraGeneration) continue;
          if (fixedView(cameraMode) && !cameraSelection) break;
        }
        if (!current()) return;
        if (owner !== cameraGeneration) continue;
        if (!cameraSelection && lostPresenter()) break;
        if (validCameraSource(observed, room.state)) return;
        // Tracking can outlast source verification. Keep a newer verified
        // view even before its controls have been published.
        const verified = cameraSelection ? cameraSelection.verifiedView : cameraMode;
        if (observed === 'Composed' && reportedGeneration !== owner &&
            currentCall(calls.generation) && fixedView(verified)) return;
        if (room.state !== 'Split' && !cameraSelection && fixedView(cameraMode)) {
          return reapplyFixedComposition(current);
        }
        await requestCorrection({ ConnectorId: 1, Layout: 'Equal' });
        if (!current()) return;
        DWS_CUR_CAMERA = undefined;
        const applied = await source.get();
        if (!current()) return;
        if (owner !== cameraGeneration || cameraConnector(applied) !== 1) continue;
      } catch (error) {
        // The command may have taken effect even if the acknowledgement was lost.
        continue;
      }
      if (room.state === 'Split' && DWS.OS_MODE === 'MTR') {
        try {
          await checkedResponse(xapi.Command.Cameras.SpeakerTrack.Set({ Behavior: 'Closeup' }));
          if (current()) await checkedResponse(xapi.Command.Cameras.SpeakerTrack.BackgroundMode.Activate());
        } catch (error) {
          console.warn('DWS: Could not restore the workspace camera.');
        }
      }
      return;
    }
    if (!current()) return;
    if (owner !== cameraGeneration) return correctManualSource(sequence, reportedGeneration);
    if (!cameraSelection && fixedView(cameraMode)) {
      return fallbackToInputOne(current);
    }
    return cameraWarning();
  }

  /**
   * Reapply the current fixed composition once. The command must succeed
   * and the live status must confirm composition without another malformed event.
   * @param {Function} ownsCorrection Current isolation predicate.
   * @returns {Promise<void>} Confirm the composition or fall back to input 1.
   */
  async function reapplyFixedComposition(ownsCorrection) {
    const generation = cameraGeneration;
    const current = () => ownsCorrection() && generation === cameraGeneration;
    const repair = { current, interrupted: false, revision: 0 };
    fixedRepair = repair;
    let observed;
    try {
      const view = cameraView(cameraMode, DWS_PRESENTER_CAM_ID);
      const acknowledgement = await checkedResponse(xapi.Command.Video.Input.SetMainVideoSource(view));
      if (!current()) return;
      if (!repair.interrupted && acknowledgement && acknowledgement.status === 'OK') {
        for (let attempt = 0; attempt < 3; attempt++) {
          const revision = repair.revision;
          const source = await xapi.Status.Video.Input.MainVideoSource.get();
          if (!current() || repair.interrupted) break;
          if (revision !== repair.revision) continue;
          observed = source;
          break;
        }
      }
    } catch (error) {
      console.warn('DWS: Fixed composition could not be confirmed.');
    } finally {
      if (fixedRepair === repair) fixedRepair = undefined;
    }
    if (!current()) return;
    const presenterVerified = cameraMode !== 'randp' || compositionPresenterCurrent();
    if (observed === 'Composed' && presenterVerified && !repair.interrupted) return;
    return fallbackToInputOne(current, cameraConnector(observed) === 1 && !repair.interrupted);
  }

  /**
   * Replace an invalid composition with input 1 and verify it under the same camera owner.
   * @param {Function} current
   * @param {boolean} [inputVerified]
   * @returns {Promise<void>} Replace an invalid composition under the same owner.
   */
  async function fallbackToInputOne(current, inputVerified = false) {
    const generation = cameraGeneration;
    if (!current()) return;
    cameraSelection = undefined;
    cameraMode = undefined;
    compositionPresenter = undefined;
    DWS_AUTOMODE_STATE = 'Off';
    const fallback = {
      current: () => pendingFallback === fallback && generation === cameraGeneration && current(),
      phase: inputVerified ? fallbackPhase.busy : fallbackPhase.selecting
    };
    pendingFallback = fallback;
    if (inputVerified) return finishManualFallback(fallback);
    await requestCorrection({ ConnectorId: 1 });
    if (!fallback.current()) return;
    fallback.phase = fallbackPhase.waiting;
    return verifyFallback(fallback);
  }

  /**
   * Retry status reads only. A later input 1 event can restart verification for the same view.
   * @param {Fallback} fallback
   * @returns {Promise<void>} Finish Manual fallback or await another input 1 event.
   */
  async function verifyFallback(fallback) {
    const { current } = fallback;
    if (fallback.phase !== fallbackPhase.waiting || !current()) return;
    fallback.phase = fallbackPhase.busy;
    let revisionBeforeRead;
    try {
      await verifyReadback(async () => {
        if (!current()) return true;
        revisionBeforeRead = inputOneRevision;
        return cameraConnector(await xapi.Status.Video.Input.MainVideoSource.get()) === 1;
      }, 'Fallback input unconfirmed');
    } catch (error) {
      if (!current()) return;
      fallback.phase = fallbackPhase.waiting;
      if (revisionBeforeRead !== inputOneRevision) return verifyFallback(fallback);
      return cameraWarning();
    }
    if (current()) return finishManualFallback(fallback);
  }

  /**
   * Release recovery after tracking and control readback. A delayed warning
   * acknowledgement must not cause a new source event to repeat those steps.
   * @param {Fallback} fallback Current correction.
   * @returns {Promise<void>} Finish tracking and report the outcome.
   */
  async function finishManualFallback(fallback) {
    const { current } = fallback;
    let tracked;
    try {
      tracked = await manualFallback(current);
      if (!current()) return;
    } finally {
      if (pendingFallback === fallback) pendingFallback = undefined;
    }
    warnManualFallback(tracked).catch(() => console.warn('DWS: Could not display camera warning.'));
  }

  /**
   * Report the verified input without keeping recovery open for the alert.
   * @param {boolean} tracked Whether Manual tracking was confirmed.
   * @returns {Promise<void>} Display the outcome.
   * @throws {Error} Alert rejected.
   */
  async function warnManualFallback(tracked) {
    await checkedResponse(xapi.Command.UserInterface.Message.Alert.Display({
      Title: 'Camera Mode', Text: tracked ? 'Fixed view unavailable. Using Manual mode on input 1.' :
        'Input 1 selected. Camera tracking unconfirmed. Select a camera mode again.', Duration: 15
    }));
  }

  /**
   * @returns {Promise<void>} Request a persistent warning when isolation cannot be confirmed.
   * @roomosxapi [Command.UserInterface.Message.Alert.Display](https://roomos.cisco.com/xapi/Command.UserInterface.Message.Alert.Display/)
   */
  async function cameraWarning() {
    console.error('DWS: Could not restore the workspace camera.');
    await xapi.Command.UserInterface.Message.Alert.Display({
      Title: 'Camera Mode', Text: 'Primary camera unconfirmed. Check the video source.', Duration: 0
    }).catch(() => console.warn('DWS: Could not display camera warning.'));
  }

  /**
   * @returns {Promise<void>} Request Closeup and log any rejected command.
   * @roomosxapi [Config.Cameras.SpeakerTrack.DefaultBehavior](https://roomos.cisco.com/xapi/Config.Cameras.SpeakerTrack.DefaultBehavior/)
   * @roomosxapi [Command.Cameras.SpeakerTrack.Set](https://roomos.cisco.com/xapi/Command.Cameras.SpeakerTrack.Set/)
   */
  async function setDefaultSpeakerTrack() {
    try {
      await checkedResponse(xapi.Config.Cameras.SpeakerTrack.DefaultBehavior.set('Closeup'));
      await checkedResponse(xapi.Command.Cameras.SpeakerTrack.Set({ Behavior: 'Closeup' }));
    } catch (error) {
      console.warn('DWS: Could not set the default speaker tracking mode.');
    }
  }

  /**
   * Invalidate stale source, mode and tracking work before a new selection or hangup.
   * @returns {void} Retire selection timers and clear voice activity history immediately.
   */
  function resetCameraHistory() {
    pendingFallback = undefined;
    cameraGeneration++;
    for (const timer of trackingRetries) clearTimeout(timer);
    trackingRetries.clear();
    cameraSelection = undefined;
    DWS_CUR_CAMERA = undefined;
    DWS_HOLD_TIME = undefined;
    DWS_DROP_AUDIENCE = 0;
  }

  /** @returns {number[]} Primary and participating Node connectors, empty in Split. */
  function audienceInputs() {
    const nodes = participatingNodes(room.state);
    return nodes.length ? [1, ...nodes.map(node => node + 1)] : [];
  }

  /**
   * Reject failed discovery reads during setup. Verified absence is a valid result.
   * @param {boolean} [retryFailures]
   * @returns {Promise<number|undefined>} Verified connector or no current presenter.
   * @throws {Error} Failed or superseded discovery when setup requests retries.
   */
  async function refreshPresenter(retryFailures = false) {
    const read = { verified: false };
    presenterRead = read;
    let failed = false;
    let connector;
    let detected = false;
    try {
      const presenter = xapi.Status.Cameras.PresenterTrack;
      const availability = await checkedResponse(presenter.Availability.get());
      if (!['Off', 'Unavailable', 'Available'].includes(availability)) throw new Error('Unknown availability');
      if (availability === 'Available') {
        const id = cameraConnector(await checkedResponse(xapi.Config.Cameras.PresenterTrack.Connector.get()));
        if (!id) throw new Error('Unknown presenter connector');
        // Even an independent Node's input remains reserved in a partial combination.
        if (id > (DWS.NWAY === 'Three Way' ? 3 : 2)) {
          const detection = await checkedResponse(presenter.PresenterDetected.get());
          if (!['True', 'False'].includes(detection)) throw new Error('Unknown presenter detection');
          connector = id;
          detected = detection === 'True';
        }
      }
    } catch (error) {
      failed = true;
      connector = undefined;
      console.warn('DWS: Could not verify Presenter Track.');
    }
    if (read !== presenterRead) {
      // Setup may reuse a completed observation. A failed or unfinished
      // replacement must still consume one attempt from the setup budget.
      if (retryFailures && !presenterRead.verified) throw new Error('Presenter discovery superseded');
      return;
    }
    read.verified = !failed;
    DWS_PRESENTER_CAM_ID = connector;
    DWS_PRESENTER_DETECTED = detected ? 'True' : 'False';
    if (failed && retryFailures) throw new Error('Presenter discovery failed');
    return connector;
  }

  // The Primary alone orders calls and selections. Retries reuse the same message.
  // A call may end while startup is still reading the audio configuration.
  // Reserve its cleanup identifier even if startCombinedCall never ran.
  /** @type {number} Monotonic call identifier shared with the Nodes. */
  let trackingCall = Math.max(1, Date.now());
  /** @type {number} Last command sequence in this tracking call. */
  let trackingSequence = 0;

  /**
   * @param {string} command
   * @returns {string} Ordered DWS4 tracking payload.
   * @throws {Error} Invalid command or exhausted sequence.
   */
  function trackingMessage(command) {
    if (!['Closeup', 'Group', 'EndCall'].includes(command) || !Number.isSafeInteger(trackingCall) ||
        trackingCall < 1 || trackingSequence >= 9999999999) throw new Error('Invalid tracking message');
    return 'Track:' + trackingCall + ':' + (++trackingSequence) + ':' + command;
  }

  /** Keep cleanup responsibility even if discovery loses the presenter connector. */
  let presenterMayTrack = false;
  /** Preserve command order across delayed acknowledgements and mode changes. */
  let presenterWork = Promise.resolve();

  /**
   * An ambiguous Persistent command requires an explicit successful Off before release.
   * @param {boolean} enabled
   * @param {number} generation
   * @param {Function} [current] Recheck queued SAM activity immediately before dispatch.
   * @returns {Promise<void>} Serialize Persistent and Off commands for the camera owner.
   * @throws {Error} Missing presenter or rejected tracking command.
   * @roomosxapi [Command.Cameras.PresenterTrack.Set](https://roomos.cisco.com/xapi/Command.Cameras.PresenterTrack.Set/)
   */
  function setPresenterTracking(enabled, generation, current = () => true) {
    const work = presenterWork.then(async () => {
      if (generation !== cameraGeneration || room.transition || !current()) return;
      if (!DWS_PRESENTER_CAM_ID && !presenterMayTrack && !enabled) return;
      if (enabled && !DWS_PRESENTER_CAM_ID) throw new Error('Presenter camera unavailable');
      if (enabled) presenterMayTrack = true;
      await checkedResponse(xapi.Command.Cameras.PresenterTrack.Set({ Mode: enabled ? 'Persistent' : 'Off' }));
      if (!enabled) presenterMayTrack = false;
    });
    presenterWork = work.catch(() => {});
    return work;
  }

  /**
   * Update presenter and speaker tracking for the owning camera generation, then notify participating Nodes.
   * @param {boolean} automatic
   * @param {number|boolean|undefined} presenter
   * @param {number} generation
   * @returns {Promise<void>} Apply local tracking before sending the corresponding Node command.
   * @throws {Error} Required camera command rejected.
   * @roomosxapi [Command.Cameras.SpeakerTrack.BackgroundMode.Activate](https://roomos.cisco.com/xapi/Command.Cameras.SpeakerTrack.BackgroundMode.Activate/)
   * @roomosxapi [Command.Cameras.SpeakerTrack.BackgroundMode.Deactivate](https://roomos.cisco.com/xapi/Command.Cameras.SpeakerTrack.BackgroundMode.Deactivate/)
   */
  async function applyTracking(automatic, presenter, generation) {
    const cameras = xapi.Command.Cameras;
    await setPresenterTracking(!!presenter, generation);
    if (generation !== cameraGeneration || room.transition) return;
    await checkedResponse(cameras.SpeakerTrack.Set({ Behavior: automatic ? 'Closeup' : 'BestOverview' }));
    if (generation !== cameraGeneration || room.transition) return;
    if (automatic) await checkedResponse(cameras.SpeakerTrack.BackgroundMode.Activate());
    else await checkedResponse(cameras.SpeakerTrack.BackgroundMode.Deactivate());
    if (generation !== cameraGeneration || room.transition) return;
    await deliverTracking(automatic ? 'Closeup' : 'Group', generation);
  }

  /**
   * Send a sequenced command and schedule retries only for affected participating Nodes.
   * @param {string} command
   * @param {number} [generation]
   * @returns {Promise<void>} Deliver once and schedule retries for failed Nodes.
   * @throws {Error} Cannot allocate a valid tracking sequence.
   */
  async function deliverTracking(command, generation) {
    const message = trackingMessage(command);
    const call = trackingCall;
    const active = calls.generation;
    const cleanup = command === 'EndCall';
    const start = calls.startRevision;
    const current = node => call === trackingCall && participatingNodes(room.state).includes(node) &&
      (cleanup ? start === calls.startRevision && !calls.active : generation === cameraGeneration && currentCall(active));
    const failures = await sendToCombinedNodes(message, current);
    for (const request of failures) retryTracking(request, cleanup, 1);
  }

  // Reuse the same sequence even for an ambiguous response. The Node ignores
  // duplicates. A later call invalidates the previous cleanup independently.
  /**
   * Reuse the original sequence. Suspend EndCall while membership is unsettled.
   * @param {object} request
   * @param {boolean} cleanup
   * @param {number} attempt
   * @returns {void} Retry at 500 ms then 1000 ms while the original scope remains valid.
   */
  function retryTracking(request, cleanup, attempt) {
    const { node, message } = request;
    const current = () => request.revision === room.revision && request.current(node);
    if (!current()) return;
    /** @returns {Promise<void>} Defer cleanup during transitions or retry the same session. */
    async function sendRetry() {
      trackingRetries.delete(timer);
      if (!current()) return;
      if (cleanup && room.transition) {
        if (!room.transition.cleanupRetries) room.transition.cleanupRetries = [];
        room.transition.cleanupRetries.push(sendRetry);
        return;
      }
      const result = await sendControl(request);
      if (result.ok || !current()) return;
      // Split may have started during the session GET, before any POST.
      // Re-enter the deferral check without spending another delivery attempt.
      if (result.retired) {
        if (cleanup) return sendRetry();
        return;
      }
      if (attempt + 1 < HTTP_ATTEMPTS) return retryTracking(request, cleanup, attempt + 1);
      console.error('DWS: ' + message + ' to Node ' + node + ' failed after retries: ' + result.reason);
    }
    const timer = setTimeout(sendRetry, 500 * attempt);
    if (!cleanup) trackingRetries.add(timer);
  }

  /**
   * @param {string} mode
   * @param {number|false|undefined} presenter
   * @returns {object} Input 1 or the participating audience composition with optional presenter.
   */
  function cameraView(mode, presenter) {
    if (mode === 'auto' || mode === 'manual') return { ConnectorId: 1 };
    const inputs = audienceInputs();
    if (mode === 'randp' && presenter) inputs.push(presenter);
    return { ConnectorId: inputs, Layout: 'Equal' };
  }

  /**
   * Reconcile tracking and the current call controls after verifying input 1.
   * @param {Function} current Whether the fallback still owns the camera.
   * @returns {Promise<boolean|undefined>} Tracking success or no result after supersession.
   */
  async function manualFallback(current) {
    if (!current()) return;
    let tracked = false;
    try {
      await applyTracking(false, false, cameraGeneration);
      tracked = true;
    } catch (error) {
      console.warn('DWS: Could not confirm Manual tracking.');
    }
    if (!current()) return;
    cameraMode = tracked ? 'manual' : undefined;
    const event = DWS.OS_MODE === 'RoomOS' ? { PanelId: callControlId('dws_automation_disabled') } : {};
    await displayCameraMode(event, cameraMode, current).catch(() => console.warn('DWS: Could not display camera mode.'));
    return tracked;
  }

  /**
   * @param {string} mode
   * @returns {boolean} Whether the requested mode uses a fixed composition.
   */
  function fixedView(mode) {
    return mode === 'sxs' || mode === 'randp';
  }

  /**
   * @param {string} mode
   * @param {*} source
   * @returns {string|undefined} Verified mode, Manual fallback or unconfirmed source.
   */
  function observedView(mode, source) {
    if (cameraConnector(source) === 1) return fixedView(mode) ? 'manual' : mode;
    if (fixedView(mode) && source === 'Composed') return mode;
  }

  /**
   * @param {string} mode
   * @param {number|false|undefined} presenter
   * @param {Function} current
   * @returns {Promise<string|undefined>} Read back the selected view while still current.
   * @throws {Error} Source rejected or unconfirmed.
   */
  async function setCameraView(mode, presenter, current) {
    await checkedResponse(xapi.Command.Video.Input.SetMainVideoSource(cameraView(mode, presenter)));
    if (!current()) return;
    const applied = observedView(mode, await xapi.Status.Video.Input.MainVideoSource.get());
    if (applied) return applied;
    throw new Error('Camera view unconfirmed');
  }

  /**
   * @param {string} mode
   * @param {object} event
   * @returns {Promise<void>} Defer during call setup or apply the authorized choice.
   */
  async function selectCameraMode(mode, event) {
    if (!['auto', 'manual', 'sxs', 'randp'].includes(mode)) return;
    // Buttons can appear before the final isolation check. Apply the latest
    // choice only after this call finishes setting its defaults.
    const selection = { mode, event, revision: presenterRevision };
    if (calls.deferSelection(selection)) return;
    return applyCameraSelection(selection);
  }

  /**
   * Apply the original selection and discovery revision after setup verification.
   * @param {CameraSelection} selection Requested mode, origin and presenter revision.
   * @returns {Promise<void>} Display the verified mode only while this call owns the selection.
   */
  async function applyCameraSelection({ mode, event, revision }) {
    if (!currentCall(calls.generation)) return;
    resetCameraHistory();
    const generation = cameraGeneration;
    const call = calls.generation;
    const current = () => generation === cameraGeneration && currentCall(call);
    cameraSelection = { verifiedView: undefined };
    const previous = cameraMode;
    const invalidated = view => view === 'randp' && revision !== presenterRevision;
    const presenter = (mode === 'auto' || mode === 'randp') && await refreshPresenter();
    if (!current()) return;
    if (invalidated(mode)) return fallbackToInputOne(current);
    const selected = mode === 'randp' && !presenter ? 'sxs' : mode;
    let changed = false;
    // Selection and rollback require the same source evidence before tracking.
    /**
     * @param {string} view Requested or previous mode.
     * @param {number|false|undefined} connector Verified presenter if applicable.
     * @returns {Promise<string|undefined>} Verified view or no result after supersession.
     * @throws {Error} Failed source or tracking operation.
     */
    async function applyView(view, connector) {
      const observed = await setCameraView(view, connector, current);
      if (!current() || invalidated(view)) return;
      changed = true;
      cameraSelection.verifiedView = observed;
      if (observed === view) {
        await applyTracking(view === 'auto', (view === 'auto' || view === 'randp') && connector, generation);
      }
      return observed;
    }

    let requested = selected;
    let applied;
    try {
      applied = await applyView(selected, presenter);
    } catch (error) {
      if (!current()) return;
      if (invalidated(selected) || invalidated(previous)) return fallbackToInputOne(current);
      requested = previous;
      try {
        // A rejected command can still change the source. Restore the last
        // verified view if the source or tracking may have changed.
        const actual = await xapi.Status.Video.Input.MainVideoSource.get();
        if (!current()) return;
        if (previous === 'randp' && !compositionPresenterCurrent()) return fallbackToInputOne(current);
        if (previous) {
          applied = changed || cameraConnector(actual) !== 1 || fixedView(previous) ?
            await applyView(previous, DWS_PRESENTER_CAM_ID) : previous;
        }
      } catch (rollback) {
        if (!current()) return;
        if (fixedView(previous)) return fallbackToInputOne(current);
        console.warn('DWS: Could not restore camera mode.');
      }
      console.error('DWS: Could not apply camera mode.');
    }
    if (!current()) return;
    if (invalidated(requested)) return fallbackToInputOne(current);
    cameraSelection = undefined;
    if (applied === 'manual' && fixedView(requested)) return fallbackToInputOne(current, true);
    cameraMode = applied;
    compositionPresenter = applied === 'randp' ? { connector: DWS_PRESENTER_CAM_ID, revision } : undefined;
    DWS_AUTOMODE_STATE = cameraMode === 'auto' ? 'On' : 'Off';
    try {
      await displayCameraMode(event, cameraMode, current);
      if (!current()) return;
      if (!cameraMode || cameraMode !== selected) {
        await xapi.Command.UserInterface.Message.Alert.Display({ Duration: '15', Title: 'Camera Mode',
          Text: cameraMode ? 'Could not change camera mode.' : 'Camera mode unconfirmed. Select a camera mode again.' });
      } else if (selected !== mode) {
        await xapi.Command.UserInterface.Message.Alert.Display({ PeripheralId: event.PeripheralId, Duration: '15',
          Title: 'Configuration Required', Text: 'Presenter Track has not been configured. Please contact your administrator.' });
      }
    } catch (error) {
      console.warn('DWS: Could not display camera mode.');
    }
  }

  /**
   * @param {object} event
   * @param {Function} [currentActivity]
   * @returns {Promise<void>} Apply a current High zone after the 3200 ms camera and 6000 ms audience holds.
   * @throws {Error} Rejected tracking or source command, reported by SAM.
   */
  async function handleSAMEvents(event, currentActivity = () => true) {
    if (calls.settingUp || cameraSelection || !currentCall(calls.generation) || !isAutomatic() || event.Zone.State !== 'High') return;
    const inputs = audienceInputs();
    if (!inputs.length) return;
    const presenter = DWS_PRESENTER_DETECTED === 'True' && DWS_PRESENTER_CAM_ID;
    const speaking = ['PRESENTER USB', 'PRESENTER ANALOG', 'PRESENTER ETHERNET'].includes(event.Zone.Label);
    const audience = event.Assets && event.Assets.Camera && Number(event.Assets.Camera.InputConnector);
    const enabled = () => acceptsActivity(speaking);
    if (!enabled() || (speaking ? !presenter : !inputs.includes(audience))) return;
    const now = Date.now();
    if (DWS_HOLD_TIME === undefined) DWS_HOLD_TIME = now;
    if (now - DWS_HOLD_TIME < 3200) return;
    const generation = cameraGeneration;
    let view;
    let camera;
    if (speaking) {
      if (DWS_CUR_CAMERA === 'Composed' && now - DWS_DROP_AUDIENCE < 6000) return;
      camera = presenter;
      view = { ConnectorId: presenter, Layout: 'Equal' };
    } else if (presenter && (DWS_CUR_CAMERA === presenter || DWS_CUR_CAMERA === 'Composed')) {
      camera = 'Composed';
      DWS_DROP_AUDIENCE = now;
      view = { ConnectorId: [presenter, audience], Layout: 'PIP', PIPPosition: 'LowerRight', PIPSize: 'Large' };
    } else {
      camera = audience;
      view = { ConnectorId: audience, Layout: 'Equal' };
    }
    DWS_HOLD_TIME = now;
    if (camera !== 'Composed' && camera === DWS_CUR_CAMERA) return;
    // A connector can change and return to the same number while tracking is pending.
    const revision = presenterRevision;
    const usesPresenter = speaking || camera === 'Composed';
    /** @returns {boolean} Whether this zone and its camera evidence still own the selection. */
    const current = () => generation === cameraGeneration && !room.transition && enabled() && currentActivity() &&
      (!usesPresenter || (revision === presenterRevision && DWS_PRESENTER_DETECTED === 'True' &&
        presenter === DWS_PRESENTER_CAM_ID));
    if (speaking) await setPresenterTracking(true, generation, current);
    if (!current()) return;
    await checkedResponse(xapi.Command.Video.Input.SetMainVideoSource(view));
    if (current()) DWS_CUR_CAMERA = camera;
  }

  /**
   * @param {number} [generation]
   * @param {string} [entry]
   * @returns {Promise<boolean>} Confirm the source before startup or call setup and pause on failure.
   */
  async function checkCallCamera(generation, entry) {
    const current = () => generation === undefined || (generation === calls.generation && !room.transition);
    const source = xapi.Status.Video.Input.MainVideoSource;
    const revision = isolationSequence;
    try {
      if (validCameraSource(await source.get(), room.state) && revision === isolationSequence) return true;
    } catch (error) {
      console.warn('DWS: Checking Primary input 1.');
    }
    for (let attempt = 0; attempt < 3 && current(); attempt++) {
      const before = isolationSequence;
      try {
        await selectPrimaryCamera();
      } catch (error) {
        // A lost acknowledgement can still leave input 1 selected.
      }
      try {
        if (cameraConnector(await source.get()) === 1 && before === isolationSequence) return true;
      } catch (error) {
        console.warn('DWS: Input 1 readback unavailable.');
      }
    }
    if (current()) await cameraWarning();
    if (!entry || !current()) return false;
    // Consume each intervening input 1 notification before arming the pause.
    // Never infer the selected source from a notification alone.
    while (current()) {
      const revisionBeforeRead = inputOneRevision;
      const before = isolationSequence;
      try {
        if (cameraConnector(await source.get()) === 1 && before === isolationSequence && current()) return true;
      } catch (error) {
        console.warn('DWS: Waiting for verified input 1.');
      }
      if (revisionBeforeRead === inputOneRevision) break;
    }
    if (current()) calls.pause(entry);
    return false;
  }


  /**
   * Transfer a live correction to a newly locked workspace before its first await.
   * @param {object} operation Transition that must recheck the interrupted source.
   * @returns {boolean} Whether isolation must be verified immediately.
   */
  function transferCorrection(operation) {
    if (!correctingSource && !fallbackInspection) return false;
    operation.interruptedSource = correctingSource || fallbackInspection.reported;
    fallbackInspection = undefined;
    isolationSequence++;
    correctingSource = undefined;
    return true;
  }

  /** @returns {boolean} Whether the current call uses Automation Mode. */
  function isAutomatic() {
    return String(DWS_AUTOMODE_STATE).toLowerCase() === 'on';
  }

  /** @returns {void} Reserve a newer Node tracking sequence before starting a Combined call. */
  function beginTrackingCall() {
    trackingCall = Math.max(Date.now(), trackingCall + 1);
    trackingSequence = 0;
  }

  /**
   * @returns {Promise<void>} Apply the call defaults after the final presenter discovery.
   * @throws {Error} Failed tracking command.
   */
  function applyCallTracking() {
    const automatic = isAutomatic();
    return applyTracking(automatic, automatic && DWS_PRESENTER_CAM_ID, cameraGeneration);
  }

  /**
   * @returns {Promise<void>} Select the Primary audience before Split or after hangup.
   * @throws {Error} Selection rejected. The caller decides when to verify the source.
   */
  async function selectPrimaryCamera() {
    await checkedResponse(xapi.Command.Video.Input.SetMainVideoSource({ ConnectorId: 1 }));
  }

  /**
   * @returns {Promise<boolean>} Whether the live source is safe during a transition.
   * @throws {Error} Source unavailable.
   */
  async function verifyPendingSource() {
    return pendingCameraAllowed(await xapi.Status.Video.Input.MainVideoSource.get());
  }

  return {
    registerCameraListeners, guardManualSource, guardPendingCamera, transferCorrection,
    checkCallCamera, verifyPendingSource, reconcileCamera, selectPrimaryCamera, cameraWarning,
    setDefaultSpeakerTrack, resetCameraHistory, resetCallCamera, selectCameraMode,
    applyCameraSelection, isAutomatic, beginTrackingCall, refreshPresenter, applyCallTracking,
    endTrackingCall: () => deliverTracking('EndCall'),
    stopPresenterTracking: () => setPresenterTracking(false, cameraGeneration),
    handleSAMEvents
  };
}
