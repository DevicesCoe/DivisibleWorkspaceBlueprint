import { fingerprint, generatedFingerprints } from './installed-package.js';
import { iosXeCompatible, persistCatalyst } from './catalyst.js';
import { codecModel, codecModelsForExperience, minimumRoomOs, normalizeSerial, primaryCompatibilityIssues, roomOsCompatible } from './device.js';
import { supportedSwitches } from './prerequisites.js';
import { roomPlan } from './plan.js';
import { canSaveDeploymentMacro, stagingOrder } from './runtime-package.js';
import { nextLogOffset, startupEvidence } from './deployment-evidence.js';
import { equipmentIssues } from './validation/equipment.js';
import { checkMacroCapacity } from './capacity.js';

class DeploymentError extends Error {}

const baseline = [
  [['HttpClient', 'Mode'], 'On'],
  [['HttpClient', 'AllowInsecureHTTPS'], 'True'],
  [['Macros', 'Mode'], 'On'],
  [['Video', 'Input', 'CameraConfigMode'], 'Auto'],
];

function retryDelay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
  });
}

function checkIdentity(serial, target) {
  if (!serial || normalizeSerial(serial) !== normalizeSerial(target.serial)) {
    throw new DeploymentError('The codec serial number differs from Installation Summary. Check the codec address.');
  }
}

function checkIdle(calls) {
  if (calls !== 0) throw new DeploymentError(calls === null
    ? 'Could not read the codec call state. Check its connection.' : 'Wait for the active call to end.');
}

function nameOf(file) {
  return file.name.replace(/\.js$/, '');
}

function sourceMatches(left, right) {
  return left.replace(/\r\n/g, '\n').trimEnd() === right.replace(/\r\n/g, '\n').trimEnd();
}

async function verifySettings(session, settings, confirmG2Audio) {
  for (const [path, expected] of settings) {
    const value = confirmG2Audio && path.join('.') === 'Audio.ConnectorSetup' && expected === 'Manual'
      ? await confirmG2Audio() : await session.readSetting(path);
    if (path.at(-1) === 'Name' ? value !== expected : value?.toLowerCase() !== expected.toLowerCase()) {
      throw new DeploymentError('Could not confirm ' + path.join(' ') + ' is ' + expected + ' on the codec.');
    }
  }
}

/**
 * Reconcile files from this installation only. A lost Save response may leave
 * the pending file present or absent. Confirm every acknowledged write.
 * @param {object} session Local or Webex codec connection.
 * @param {object[]} inventory Fresh macro names and activation flags.
 * @param {object[]} files Expected files with generated settings.
 * @param {object} history Per-serial staging evidence, held only in this session.
 * @param {'retry'|'staged'|'started'} phase Required completeness and activation flags.
 * @param {Function} checking Select the file shown in deployment progress.
 * @returns {Promise<string|undefined>} Owned active entry to deactivate on retry.
 */
async function verifyInventory(session, inventory, files, history, phase, checking) {
  const complete = phase !== 'retry';
  if (!Array.isArray(inventory)) throw new DeploymentError('Could not verify the macro inventory.');
  const expected = new Map(files.map(file => [nameOf(file), file]));
  const seen = new Set();
  let previous;
  for (const { name, active } of inventory) {
    const invalid = typeof name !== 'string' || !name || typeof active !== 'boolean' || seen.has(name);
    const blueprint = typeof name === 'string' && /^DWS_/i.test(name);
    if (invalid || blueprint) checking(canSaveDeploymentMacro(name) ? name + '.js' : undefined);
    if (invalid) throw new DeploymentError('Could not verify a unique macro inventory.');
    seen.add(name);
    if (!blueprint) continue;
    const file = expected.get(name);
    // Only a lost Activate or Deactivate reply permits either flag on retry.
    const entry = file?.active === true;
    if (active && (!entry || phase === 'staged' || history.activation === 'inactive')) {
      throw new DeploymentError('Check for active Blueprint macros outside this Deployment session.');
    }
    if (!active && entry && (phase === 'started' || history.activation === 'active')) {
      throw new DeploymentError('The expected Blueprint entry is inactive.');
    }
    if (!file || (!history.saved.has(name) && history.pending !== name)) {
      throw new DeploymentError('The codec contains Blueprint macros outside this Deployment session.');
    }
    await verifyFile(session, file, active);
    if (history.pending === name) history.saved.add(name);
    if (active) previous = name;
  }
  for (const [name, file] of expected) {
    if ((complete || history.saved.has(name)) && !seen.has(name)) {
      checking(file.name);
      throw new DeploymentError('A previously saved macro is missing.');
    }
  }
  if (!complete) {
    history.pending = undefined;
    history.activation = previous ? 'active' : 'inactive';
  }
  return previous;
}

/**
 * @param {object} session Codec connection.
 * @param {object} file Expected saved source.
 * @param {boolean} active Required activation flag.
 * @returns {Promise<void>} Resolves only after matching content and status.
 */
async function verifyFile(session, file, active) {
  const saved = await session.readMacro(nameOf(file));
  if (saved?.active !== active || typeof saved.source !== 'string' || !sourceMatches(saved.source, file.content)) {
    throw new DeploymentError('Could not confirm the saved macro source and activation state.');
  }
}

function verifyObservation(target, observed, room, index) {
  checkIdle(observed.activeCalls);
  const model = codecModel(observed.platform);
  if (!codecModelsForExperience(room.experience).includes(model) ||
      model !== codecModel(target.model) || !observed.macros || !observed.peripherals) {
    throw new DeploymentError('Hardware or inventory differs from the reviewed codec. Check Room Architecture and Peripheral Validation.');
  }
  if (observed.experience !== room.experience) {
    throw new DeploymentError(observed.experience
      ? 'The codec Software Experience differs from Room Architecture.'
      : 'The codec did not report a supported Software Experience through PrimaryPlatformExperience.');
  }
  if (roomOsCompatible(observed.roomOs) !== true) {
    throw new DeploymentError('Verify RoomOS ' + minimumRoomOs + ' or newer on this Codec.');
  }
  if (index) return;
  const issues = primaryCompatibilityIssues(observed);
  if (issues.length) throw new DeploymentError(issues.join(' '));
  if (model === 'Codec EQ' && observed.avIntegrator !== true) throw new DeploymentError('Verify the AV Integrator license on the Primary Codec EQ.');
  const inputs = room.topology === 'three-way' ? 3 : 2;
  if (observed.videoInputs?.length !== inputs || observed.videoInputs.some((value) => value !== true)) {
    throw new DeploymentError('Confirm that all ' + inputs + ' required Primary video inputs are connected.');
  }
}

function validCredential(credential) {
  return Boolean(credential?.username && !credential.username.includes(':') && credential.password);
}

export async function deployRoom({ reviewed, credentials, switchResult, saveSwitch = false, cloud = false, open, activationHistory = new Map(),
  signal, prepareValidation, onProgress = () => {}, wait = retryDelay }) {
  const { target, room, settings } = reviewed;
  const threeWay = room.topology === 'three-way';
  const targets = [target, ...settings.nodes];
  const sessions = new Set();
  let plans;
  try {
    plans = roomPlan(reviewed);
    if ((room.displays != null && !['1', '2'].includes(room.displays)) ||
        !['two-way', 'three-way'].includes(room.topology)) throw new DeploymentError();
  } catch {
    onProgress({ index: 0, phase: 'preflight', state: 'failed', detail: 'Check the runtime files and Room Architecture.' });
    return { state: 'failed', writeAttempted: false };
  }
  let step = { index: 0, label: plans[0].label, phase: 'preflight' };
  let writeAttempted = false;

  function report(index, phase, state, detail, evidence, filename) {
    step = { index, label: plans[index].label, phase, filename };
    onProgress({ ...step, state, detail, evidence });
  }

  function reportSwitch(phase, state, detail) {
    step = { subject: 'switch', label: 'Switch', phase };
    onProgress({ ...step, state, detail });
  }

  async function openTarget(index, openingSignal = signal) {
    openingSignal?.throwIfAborted();
    const session = await open(targets[index], index, openingSignal);
    sessions.add(session);
    if (openingSignal?.aborted) {
      close(session);
      openingSignal.throwIfAborted();
    }
    return session;
  }

  function close(session) {
    sessions.delete(session);
    session.close();
  }

  function cancel() {
    for (const session of sessions) close(session);
  }

  async function canChange(session, index) {
    signal?.throwIfAborted();
    checkIdentity(await session.readIdentity(), targets[index]);
    checkIdle(await session.readActiveCalls());
    signal?.throwIfAborted();
  }

  async function verifyStartup({ index, files, history }, offset) {
    const entry = files.find(file => file.active);
    const timeout = AbortSignal.timeout(index ? 25_000 : 90_000);
    const startupSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const delays = [0, 1_000, 2_000, 3_000, ...Array(index ? 4 : 17).fill(5_000)];
    let connection;
    function closeStartupConnection() {
      if (connection) close(connection);
      connection = undefined;
    }
    startupSignal.addEventListener('abort', closeStartupConnection, { once: true });
    report(index, 'startup', 'running', 'Waiting for startup and readiness confirmation.', startupEvidence([], offset, index > 0), entry.name);
    try {
      for (const delay of delays) {
        if (delay) await wait(delay, startupSignal);
        if (startupSignal.aborted) break;
        if (!connection) {
          try {
            connection = await openTarget(index, startupSignal);
          } catch {
            signal?.throwIfAborted();
            continue;
          }
          const serial = await connection.readIdentity();
          if (startupSignal.aborted) break;
          if (!serial) {
            closeStartupConnection();
            continue;
          }
          checkIdentity(serial, targets[index]);
        }
        const logs = await connection.readMacroLogs(offset);
        if (!logs) {
          closeStartupConnection();
          continue;
        }
        const evidence = startupEvidence(logs, offset, index > 0);
        if (evidence.every(({ verified }) => verified)) {
          report(index, 'startup', 'running', 'Checking the activated package.', evidence);
          await verifyInventory(connection, await connection.readMacroInventory(), files, history, 'started',
            filename => report(index, 'startup', 'running', 'Verifying the installed macro.', evidence, filename));
          startupSignal.throwIfAborted();
          report(index, 'startup', 'verified', 'Fresh readiness and the complete activated package verified.', evidence);
          if (index === 0) {
            reportSwitch('startup', 'running', 'Checking switch registration on the Primary.');
            let registered = false;
            const serial = normalizeSerial(switchResult.serial);
            for (const delay of [0, 1_000, 2_000]) {
              if (delay) await wait(delay, startupSignal);
              const inventory = await connection?.readPeripherals();
              if (inventory?.some(({ type, id, serial: installed }) => type === 'ControlSystem' &&
                  normalizeSerial(installed || id || '') === serial)) {
                registered = true;
                break;
              }
            }
            signal?.throwIfAborted();
            if (registered) reportSwitch('startup', 'registered', 'Registered');
            else reportSwitch('startup', 'warning', 'Could not confirm local Link-Local Switch registration on the Primary.');
          }
          return;
        }
        report(index, 'startup', 'running', 'Waiting for startup and readiness confirmation.', evidence, entry.name);
      }
      signal?.throwIfAborted();
      throw new DeploymentError('Startup verification timed out while waiting for the required log messages.');
    } finally {
      startupSignal.removeEventListener('abort', closeStartupConnection);
      closeStartupConnection();
    }
  }

  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (settings.nodes.length !== (threeWay ? 2 : 1) ||
        new Set(targets.map(({ host }) => host)).size !== targets.length ||
        new Set(targets.map(({ serial }) => normalizeSerial(serial))).size !== targets.length ||
        !targets.every(({ host, serial }) => host && normalizeSerial(serial)) ||
        !['cisco', 'mtr'].includes(room.experience) ||
        !supportedSwitches(room.topology).some(([model]) => model === room.switchModel)) {
      throw new DeploymentError('Check the reviewed codec addresses, serial numbers, and Room Architecture.');
    }
    if (!validCredential(credentials.nodes) || !validCredential(credentials.switch) || !/^\d{1,12}$/.test(credentials.pin)) {
      throw new DeploymentError(cloud ? 'Complete Local accounts, Switch Validation, and the Advanced Settings PIN first.'
        : 'Complete Local Sign-In, Switch Validation, and the Advanced Settings PIN first.');
    }
    if (switchResult?.state !== 'verified' || !switchResult.serial || iosXeCompatible(switchResult.version) !== true ||
        (switchResult.model !== room.switchModel && !switchResult.model?.startsWith(room.switchModel + '-'))) {
      throw new DeploymentError('Complete Switch Validation for the selected Catalyst switch first.');
    }
    if (activationHistory.size && (activationHistory.size !== targets.length ||
        targets.some((device, index) => activationHistory.get(normalizeSerial(device.serial))?.index !== index))) {
      throw new DeploymentError('The codec assignments differ from the previous Deployment attempt.');
    }
    const devices = [];
    for (const [index, device] of targets.entries()) {
      report(index, 'preflight', 'running', 'Checking codec identity, Software Experience, and baseline settings.');
      const session = await openTarget(index);
      checkIdentity(await session.readIdentity(), device);
      const observed = index ? await session.readNodeChecks() : await session.readChecks(threeWay);
      verifyObservation(device, observed, room, index);
      await verifySettings(session, baseline);
      const baselineOffset = nextLogOffset(await session.readMacroLogs());
      if (baselineOffset === null) throw new DeploymentError('Could not read startup logs on the codec.');
      devices.push({ session, observed, index, baselineOffset });
    }

    if (reviewed.equipment) {
      const issues = equipmentIssues(devices.map(d => d.observed.peripherals), reviewed.equipment, room.experience === 'mtr');
      if (issues.length) throw new DeploymentError(issues[0]);
    }
    const fresh = { ...reviewed, primary: devices[0].observed, nodeChecks: devices.slice(1).map(({ observed }) => ({ observed })) };
    const reviewedInventory = {
      ...reviewed,
      primary: { ...reviewed.primary, platform: fresh.primary.platform },
      nodeChecks: reviewed.nodeChecks.map(({ observed }, index) => ({ observed: { ...observed, platform: fresh.nodeChecks[index].observed.platform } })),
    };
    const presenter = settings.microphoneSource;
    report(0, 'preflight', 'running', 'Confirming the reviewed room equipment.');
    if (!presenter || presenter === 'ip' || (presenter.startsWith('ip:') &&
        !fresh.primary.peripherals.some(({ type, serial }) => type === 'AudioMicrophone' && serial === presenter.slice(3)))) {
      throw new DeploymentError('The reviewed presenter microphone is unavailable.');
    }
    if (JSON.stringify(roomPlan(fresh)) !== JSON.stringify(roomPlan(reviewedInventory))) {
      throw new DeploymentError('The observed room equipment differs from Installation Summary. Review Peripheral Validation again.');
    }
    const payload = roomPlan(fresh, credentials);
    const { manifest, revision } = reviewed.macroFiles[0];
    for (const device of devices) {
      const { session, observed, index } = device;
      const serial = normalizeSerial(targets[index].serial);
      device.files = stagingOrder(payload[index].macros, manifest);
      const plan = await fingerprint(JSON.stringify(device.files));
      const history = activationHistory.get(serial) ?? { index, revision, plan, saved: new Set(), activation: 'inactive' };
      device.history = history;
      report(index, 'preflight', 'running', 'Checking the codec’s macro inventory.');
      if (history.revision !== revision || history.plan !== plan) throw new DeploymentError('The runtime package changed during Deployment.');
      device.previous = await verifyInventory(session, observed.macros, device.files, history, 'retry',
        filename => report(index, 'preflight', 'running', 'Checking the previous staging attempt.', undefined, filename));
      report(index, 'preflight', 'running', 'Checking the codec’s macro capacity.');
      const capacity = await checkMacroCapacity(session, observed.macros, device.files);
      if (capacity.state !== 'verified') throw new DeploymentError(capacity.message);
      report(index, 'preflight', 'complete', 'Codec preflight passed.');
    }

    if (prepareValidation) {
      for (const { session, index, observed } of devices) {
        report(index, 'preflight', 'running', 'Checking Deployment Validation read access.');
        const issue = await prepareValidation(session, index, observed, await generatedFingerprints(payload[index].macros));
        if (issue) throw new DeploymentError(issue);
        report(index, 'preflight', 'complete', 'Codec preflight passed.');
      }
    }
    if (saveSwitch) {
      reportSwitch('preflight', 'running', 'Saving and rechecking the Catalyst configuration.');
      const primary = devices[0].session;
      await canChange(primary, 0);
      try {
        if (cloud) await primary.persistCatalyst(credentials.switch, room, switchResult);
        else await persistCatalyst(primary, credentials.switch, room, switchResult, signal);
      } catch (error) {
        signal?.throwIfAborted();
        throw new DeploymentError(error.message);
      }
      reportSwitch('preflight', 'saved', 'Catalyst startup configuration saved and rechecked.');
    }

    // Bind even codecs not yet staged to their original role and serial.
    for (const { index, history } of devices) activationHistory.set(normalizeSerial(targets[index].serial), history);
    for (const { session, index, previous, files, history, observed } of devices) {
      const plan = payload[index];
      report(index, 'staging', 'running', 'Saving and reading back the planned settings and inactive macros.');
      await canChange(session, index);
      writeAttempted = true;
      if (previous) {
        const entry = files.find(file => file.active);
        // A running entry could have checkpointed a transition since preflight.
        await verifyInventory(session, await session.readMacroInventory(), files, history, 'started',
          filename => report(index, 'staging', 'running', 'Rechecking the active package.', undefined, filename));
        report(index, 'staging', 'running', 'Deactivating the previous entry.', undefined, entry.name);
        signal?.throwIfAborted();
        history.activation = 'uncertain';
        await session.setMacroActive(previous, false);
        history.activation = 'inactive';
        await verifyFile(session, entry, false);
      }
      if (cloud && plan.settings.length && session.setSettings) {
        signal?.throwIfAborted();
        try {
          await session.setSettings(plan.settings);
        } catch (error) {
          signal?.throwIfAborted();
          if (error.cause === 429) {
            const delay = Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0
              ? 'Wait ' + error.retryAfter + (error.retryAfter === 1 ? ' second' : ' seconds') + ' before retrying.'
              : 'Wait before retrying.';
            throw new DeploymentError('Webex limited the rate of Codec settings updates (HTTP 429). ' + delay);
          }
          const status = Number.isInteger(error.cause) ? ' (HTTP ' + error.cause + ')' : '';
          throw new DeploymentError('Webex did not confirm the Codec settings' + status +
            '. Check its status and permissions in Control Hub before retrying.');
        }
      } else {
        for (const [path, value] of plan.settings) {
          signal?.throwIfAborted();
          await session.setSetting(path, value);
        }
      }
      for (const file of files) {
        report(index, 'staging', 'running', 'Saving and verifying the inactive macro.', undefined, file.name);
        signal?.throwIfAborted();
        const name = nameOf(file);
        const overwrite = history.saved.has(name);
        if (overwrite) await verifyFile(session, file, false);
        signal?.throwIfAborted();
        history.pending = name;
        await session.saveMacro(name, file.content, overwrite);
        history.saved.add(name);
        history.pending = undefined;
        await verifyFile(session, file, false);
      }
      report(index, 'staging', 'running', 'Checking the planned settings.');
      const g2 = cloud && index === 0 && codecModel(observed.platform) === 'Codec Pro G2';
      await verifySettings(session, plan.settings, g2 && session.confirmG2Audio
        ? () => session.confirmG2Audio(() => canChange(session, index), wait) : undefined);
      report(index, 'staging', 'complete', 'Settings and inactive macros verified.');
    }

    // A later save can invalidate an earlier readback. Recheck the full room
    // before permitting the very first activation.
    for (const { session, index, files, history } of devices) {
      report(index, 'staging', 'running', 'Checking the complete inactive package.');
      await canChange(session, index);
      await verifyInventory(session, await session.readMacroInventory(), files, history, 'staged',
        filename => report(index, 'staging', 'running', 'Verifying the inactive macro.', undefined, filename));
      report(index, 'staging', 'complete', 'Settings and inactive macros verified.');
    }

    for (const device of [...devices.slice(1), devices[0]]) {
      const { session, index, history } = device;
      const entry = payload[index].macros.find(({ active }) => active);
      report(index, 'startup', 'running', 'Activating the entry and restarting the macro runtime.', undefined, entry.name);
      await canChange(session, index);
      history.activation = 'uncertain';
      await session.setMacroActive(nameOf(entry), true);
      history.activation = 'active';
      signal?.throwIfAborted();
      // Exclude messages produced by activation before the requested restart.
      const offset = nextLogOffset(await session.readMacroLogs());
      if (offset === null || offset < device.baselineOffset) {
        throw new DeploymentError('Could not establish which startup messages are new.');
      }
      signal?.throwIfAborted();
      await session.restartRuntime();
      close(session);
      await verifyStartup(device, offset);
    }
    signal?.throwIfAborted();
    activationHistory.clear();
    return { state: 'verified' };
  } catch (error) {
    const detail = signal?.aborted ? 'Deployment was interrupted.' : error instanceof DeploymentError ? error.message
      : cloud ? 'The Codec did not confirm this step through Webex. Check its status and permissions in Control Hub before retrying.'
        : 'The codec did not confirm this step. Check the connection and codec Web UI before redeploying.';
    onProgress({ ...step, detail, state: 'failed' });
    return { state: 'failed', writeAttempted };
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}
