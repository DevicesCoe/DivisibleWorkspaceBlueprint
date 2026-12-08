import { codecModel, normalizeSerial, primaryCompatibilityIssues, supportedCodecModels } from './device.js';
import { baselineEvidence, supportedSwitches } from './prerequisites.js';
import { roomPlan } from './plan.js';
import { initializationEvidence, nextLogOffset } from './deployment-evidence.js';
import { checkMacroCapacity } from './capacity.js';

class DeploymentError extends Error {}

const retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function checkIdentity(serial, target) {
  if (!serial || normalizeSerial(serial) !== normalizeSerial(target.serial)) {
    throw new DeploymentError('Could not confirm the reviewed serial number. Check the codec address and serial number.');
  }
}

function checkIdle(calls) {
  if (calls !== 0) throw new DeploymentError(calls === null
    ? 'The codec did not report its call state. Reconnect and check again.'
    : 'Wait for all active calls to end.');
}

function savedSplit(macro) {
  const state = macro?.source?.match(/(?:^|\n)\s*(?:const STATE\s*=|["']?STATE["']?\s*:)\s*(['"])([^\r\n]*?)\1\s*[,;\r\n}]/);
  return state?.[2] === 'Split';
}

function sourceMatches(left, right) {
  return left.replace(/\r\n/g, '\n').trimEnd() === right.replace(/\r\n/g, '\n').trimEnd();
}

function nameOf(file) {
  return file.name.replace(/\.js$/, '');
}

async function verifySavedFile(session, file) {
  const saved = await session.readMacro(nameOf(file));
  if (saved?.active !== false || !sourceMatches(saved.source, file.content)) {
    throw new DeploymentError('Could not confirm the saved, inactive ' + file.name + '.');
  }
}

async function verifySettings(session, settings) {
  for (const [path, expected] of settings) {
    const value = await session.readSetting(path);
    const inputName = path.at(-1) === 'Name';
    if (inputName ? value !== expected : value?.toLowerCase() !== expected.toLowerCase()) {
      throw new DeploymentError('Could not confirm ' + path.join(' ') + ' on the codec.');
    }
  }
}

async function checkExisting(session, plan, observed) {
  const expected = new Set(plan.macros.map(nameOf));
  const setupMacros = ['DWS_Wizard', 'DWS_Setup', 'DWS_Sec_Startup'];
  const otherRole = plan.settings.length ? 'DWS_Node' : 'DWS_Core';
  const conflicts = observed.macros.filter(({ name, active }) =>
    (setupMacros.includes(name) || name === otherRole) && active !== false);
  if (conflicts.length) throw new DeploymentError('Stop ' + conflicts.map(({ name }) => name).join(', ') + ' in the codec Web UI before using the web installer.');
  const installed = observed.macros.filter(({ name }) => expected.has(name));
  if (installed.some(({ active }) => active === null)) {
    throw new DeploymentError('Could not verify the activation state of the existing Blueprint macros.');
  }
  const entry = plan.macros.find(({ active }) => active);
  if (installed.some(({ name, active }) => active && name === nameOf(entry)) && !savedSplit(await session.readMacro('DWS_State'))) {
    throw new DeploymentError('An existing Blueprint runtime is active. Confirm the room is in Split in the codec UI before reinstalling.');
  }
  return installed;
}

function verifyObservation(target, observed, threeWay, index) {
  checkIdle(observed.activeCalls);
  const baseline = baselineEvidence(observed, index ? 'Node Codec' : 'Primary Codec');
  if (baseline.state !== 'verified') {
    throw new DeploymentError(baseline.state === 'failed' ? baseline.text : 'Some required baseline settings are unavailable. Check the account and reconnect.');
  }
  const compatible = primaryCompatibilityIssues(index ? { ...observed, avIntegrator: null } : observed);
  if (compatible.length) throw new DeploymentError(compatible.join(' '));
  if (!supportedCodecModels.includes(codecModel(observed.platform)) ||
      !/^(?:(?:room\s*os|ce)\s*)?\d+\.\d+/i.test(observed.roomOs ?? '') || !observed.macros || !observed.peripherals) {
    throw new DeploymentError('The codec did not report its hardware, RoomOS or inventory. Check device access and retry.');
  }
  if (index && codecModel(observed.platform) !== target.model) throw new DeploymentError('The observed Node model differs from the reviewed model.');
  if (index) return;
  if (codecModel(observed.platform) === 'Codec EQ' && observed.avIntegrator !== true) throw new DeploymentError('Verify the AV Integrator license on the Primary Codec EQ.');
  const inputs = threeWay ? 3 : 2;
  if (observed.videoInputs?.length !== inputs || observed.videoInputs.some((value) => value !== true)) {
    throw new DeploymentError('Confirm that all ' + inputs + ' required Primary video inputs are connected and reporting.');
  }
}

export async function deployRoom({ reviewed, release, credentials, open, switchCertified, validateSwitch, requireLogs = false, keepSessions = false, signal, onProgress = () => {}, wait = retryDelay }) {
  const { target, room, settings } = reviewed;
  const threeWay = room.topology === 'three-way';
  const targets = [target, ...settings.nodes];
  const sessions = new Set();
  let stage = 'Preflight';
  let label = 'Room';
  let writeAttempted = false;
  const preview = roomPlan(reviewed);

  function announce(plan, nextStage, detail, state = 'running') {
    label = plan.label;
    stage = nextStage;
    onProgress({ label, stage, detail, state });
  }

  async function openTarget(device, index) {
    signal?.throwIfAborted();
    const session = await open(device, index);
    sessions.add(session);
    signal?.throwIfAborted();
    return session;
  }

  function close(session) {
    sessions.delete(session);
    session.close();
  }

  function cancel() {
    for (const session of sessions) close(session);
  }

  async function canChange(session, device) {
    signal?.throwIfAborted();
    checkIdentity(await session.readIdentity(), device);
    checkIdle(await session.readActiveCalls());
  }

  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (settings.nodes.length !== (threeWay ? 2 : 1) ||
        new Set(targets.map(({ host }) => host)).size !== targets.length ||
        new Set(targets.map(({ serial }) => normalizeSerial(serial))).size !== targets.length ||
        !targets.every(({ serial }) => normalizeSerial(serial)) ||
        !supportedSwitches(room.topology).some(([model]) => model === room.switchModel)) {
      throw new DeploymentError('Check the codec addresses, distinct serial numbers and switch model before deploying.');
    }
    if (release.tag !== reviewed.release.tag || release.files.some(({ source }) => !source?.trim())) {
      throw new DeploymentError('The reviewed release could not be reverified. Select it again in Configuration.');
    }

    const devices = [];
    for (const [index, device] of targets.entries()) {
      const plan = preview[index];
      announce(plan, 'Preflight', 'Checking identity, call state and required settings.');
      const session = await openTarget(device, index);
      checkIdentity(await session.readIdentity(), device);
      const observed = index ? await session.readNodeChecks() : await session.readChecks(threeWay);
      verifyObservation(device, observed, threeWay, index);
      const installed = await checkExisting(session, plan, observed);
      devices.push({ session, observed, installed, device, index });
      announce(plan, 'Preflight', 'Identity and required codec checks verified.', 'complete');
    }

    const primary = devices[0];
    announce(preview[0], 'Switch check', 'Reading Catalyst status through the Primary Codec.');
    const switchCheck = validateSwitch
      ? await validateSwitch(primary.session)
      : await primary.session.readSwitch(credentials.switch, false);
    if (switchCheck.state !== 'verified' && (validateSwitch || switchCheck.state !== 'unavailable' || !switchCertified)) {
      throw new DeploymentError(switchCheck.message);
    }
    announce(preview[0], 'Switch check', switchCheck.state === 'verified'
      ? 'Catalyst IOS XE ' + switchCheck.version + ' verified.' : 'Using the installer’s switch certification.', 'complete');

    const presenter = settings.microphoneSource;
    if (!presenter || presenter === 'ip' || (presenter.startsWith('ip:') &&
        !primary.observed.peripherals.some(({ type, serial }) => type === 'AudioMicrophone' && serial === presenter.slice(3)))) {
      throw new DeploymentError('The reviewed presenter microphone is unavailable. Select it again in Configuration.');
    }
    const fresh = { ...reviewed, release, primary: primary.observed,
      nodeChecks: devices.slice(1).map(({ observed }) => ({ observed })) };
    if (JSON.stringify(roomPlan(fresh)) !== JSON.stringify(preview)) {
      throw new DeploymentError('The observed room configuration changed. Verify the equipment and review the revised plan.');
    }
    const payload = roomPlan(fresh, credentials);
    for (const { session, observed, index } of devices) {
      const plan = payload[index];
      announce(plan, 'Macro capacity', 'Checking the post-install macro count and storage.');
      const capacity = await checkMacroCapacity(session, observed.macros, plan.macros);
      if (capacity.state !== 'verified') throw new DeploymentError(capacity.message);
      announce(plan, 'Macro capacity', capacity.message, 'complete');
    }
    const ordered = [...devices.slice(1), primary];
    if (requireLogs) {
      for (const device of devices) {
        announce(payload[device.index], 'Macro logs', 'Capturing the existing log offset.');
        device.logOffset = nextLogOffset(await device.session.readMacroLogs());
        if (device.logOffset === null) throw new DeploymentError('Could not capture the existing macro log offset. Check the Codec Web UI before retrying.');
        announce(payload[device.index], 'Macro logs', 'Existing log offset captured.', 'complete');
      }
    }

    for (const { session, device, index, installed } of ordered) {
      const plan = payload[index];
      announce(plan, 'Stage settings and files', 'Saving and reading back the planned changes.');
      await canChange(session, device);
      for (const macro of installed.filter(({ active }) => active)) {
        writeAttempted = true;
        await session.setMacroActive(macro.name, false);
      }
      for (const [path, value] of plan.settings) {
        writeAttempted = true;
        await session.setSetting(path, value);
      }
      for (const file of plan.macros) {
        writeAttempted = true;
        await session.saveMacro(nameOf(file), file.content);
        await verifySavedFile(session, file);
      }
      await verifySettings(session, plan.settings);
      announce(plan, 'Stage settings and files', 'Settings and inactive macro files read back successfully.', 'complete');
    }

    for (const { session, device, index, logOffset } of ordered) {
      const plan = payload[index];
      const entry = plan.macros.find(({ active }) => active);
      announce(plan, 'Activate and restart', 'Starting ' + entry.name + ' on this codec.');
      await canChange(session, device);
      await session.setMacroActive(nameOf(entry), true);
      await session.restartRuntime();
      if (!keepSessions) close(session);
      announce(plan, 'Activate and restart', 'Runtime restart acknowledged.', 'complete');
      announce(plan, 'Verify Split', 'Reconnecting to read the runtime and saved room state.');

      let verified = false;
      for (const delay of [0, 1_000, 2_000, 4_000]) {
        if (delay) await wait(delay);
        let connection;
        try {
          connection = keepSessions ? session : await openTarget(device, index);
        } catch {
          signal?.throwIfAborted();
          continue;
        }
        try {
          checkIdentity(await connection.readIdentity(), device);
          const [running, macro, state] = await Promise.all([
            connection.runtimeRunning(), connection.readMacro(nameOf(entry)), connection.readMacro('DWS_State'),
          ]);
          verified = running === true && macro?.active === true && sourceMatches(macro.source, entry.content) &&
            state?.active === false && savedSplit(state);
          if (verified) {
            verified = index
              ? (await connection.readSetting(['Video', 'Input', 'Connector', 2, 'Name'])) === 'First Screen from Primary' &&
                (await connection.readSetting(['Standby', 'Control'])) === 'On'
              : (await connection.readSplitWidget()) === 'Split';
          }
          if (verified && requireLogs) {
            for (const file of plan.macros.filter(({ name, active }) => !active && name !== 'DWS_State.js')) {
              await verifySavedFile(connection, file);
            }
            await verifySettings(connection, plan.settings);
            const evidence = initializationEvidence(await connection.readMacroLogs(logOffset), logOffset, index > 0);
            if (evidence === 'failed') throw new DeploymentError('The Codec reported an initialization error. Review its macros log in the Web UI.');
            verified = evidence === 'verified';
          }
          if (verified) break;
        } finally {
          if (!keepSessions) close(connection);
        }
      }
      if (!verified) throw new DeploymentError('Could not confirm Split, macro readback or initialization after restart. Check the macro logs and room state in the Codec Web UI.');
      const evidence = requireLogs ? ' Macro initialization verified from new log entries.' : '';
      announce(plan, 'Verify Split', (index
        ? 'Runtime active, saved Split state and Node settings verified.'
        : 'Runtime active, saved Split state and room controls verified.') + evidence, 'verified');
    }
    return { state: 'verified' };
  } catch (error) {
    // Only approved progress text may reach the UI. Transport errors and macro bodies can contain secrets.
    const detail = signal?.aborted ? 'The attempt was interrupted.'
      : (error instanceof DeploymentError ? error.message : 'The codec did not confirm this step. Check the connection and inspect the codec before retrying.');
    onProgress({ label, stage, detail, state: 'failed' });
    return { state: 'failed', writeAttempted };
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!keepSessions) cancel();
  }
}
