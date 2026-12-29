import { fingerprint, generatedFingerprint, installedPackage, matchesInventory } from '../installed-package.js';
import { savedRoomState } from '../deployment-evidence.js';
import { codecModel, normalizeSerial, openCodecSession } from '../device.js';
import { openWebexCodec } from '../webex/codec.js';
import { sameWebexTarget } from '../webex/api.js';
import { isSpeaker } from './equipment.js';
import { reportAlias } from './fields.js';
import { createValidation, peripheralResult, phases } from './engine.js';

const role = i => i ? 'Node ' + i : 'Primary';

// Construct the record explicitly. No spread of credentials, generated configuration,
// deployment responses, Webex profile or raw device evidence into the report.
export async function prepareInstallation({ reviewed, macroFiles, switchResult, targets, orgId, wiring, simulated = false }) {
  const { room, settings, target, equipment } = reviewed;
  const source = settings.microphoneSource;
  const { files, roles } = await installedPackage(macroFiles);
  const rooms = [target, ...settings.nodes].map((device, i) => {
    const { scheduler, schedulerId, controllerId } = equipment[i];
    const observed = i ? reviewed.nodeChecks[i - 1].observed : reviewed.primary;
    const devices = observed.peripherals.flatMap(p => {
      if (isSpeaker(p)) return [{ type: 'Speaker', id: p.serial || p.id, name: p.name }];
      if (p.type === 'AudioMicrophone') return [{ type: 'Microphone', id: p.serial, name: p.name }];
      if (p.type === 'TouchPanel' && p.role === 'Controller') {
        return [{ type: 'Controller', id: p.id, serial: p.serial, attachment: p.id === controllerId ? 'Selected' : 'Retained' }];
      }
      if (p.type === 'RoomScheduler' || (p.type === 'TouchPanel' && ['Scheduler', 'RoomScheduler'].includes(p.role))) {
        const attachment = scheduler === 'Movable' && p.id !== schedulerId ? 'Direct' : scheduler;
        return [{ type: 'Scheduler', id: p.id, serial: p.serial, attachment }];
      }
      return [];
    });
    return { role: role(i), host: device.host, serial: device.serial, model: device.model,
      alias: reportAlias(device.alias), deviceId: targets?.[i].id, softwareExperience: targets?.[i].softwareExperience,
      scheduler, devices, started: false };
  });
  const design = { simulated, workflow: targets ? 'Cloud' : 'Local', orgId, rooms, files, roles, wiring,
    revision: macroFiles[0].revision, experience: room.experience, displays: Number(room.displays),
    switchModel: room.switchModel, switchSerial: switchResult.serial, ios: switchResult.version,
    automation: settings.automation, reinforcement: settings.reinforcement === true,
    microphone: source.startsWith('ip:') ? 'Cisco' : ({ usb: 'USB', analog: 'Analog', none: 'None' })[source],
    deployment: [] };
  if (targets && !orgId) throw new Error('Verify your Webex organization before Deployment.');
  return {
    async preflight(session, index, observed, generated) {
      const room = rooms[index];
      room.version = observed.roomOs;
      room.generated = generated;
      if (!room.devices.some(d => d.type === 'Microphone' && (index || source !== 'ip:' + d.id))) {
        return room.role + ' requires a separate Audience Microphone.';
      }
      if (room.devices.some(d => !d.id || rooms.slice(0, index).some(other => other.devices.some(p => p.id === d.id)))) {
        return room.role + ' has a missing or duplicate peripheral identity.';
      }
      const connected = await session.validation.inventory();
      room.cameras = await session.validation.cameras();
      if (!room.cameras?.length) return room.role + ' needs a connected camera with a readable serial number.';
      if (room.cameras.some(camera => rooms.slice(0, index).some(other =>
        other.cameras.some(c => c.serial === camera.serial)))) return room.role + ' reports a camera assigned to another Codec.';
      if (!connected || connected.length !== room.devices.length || !room.devices.every(d =>
        connected.filter(p => p.id === d.id && p.type === d.type && p.connected).length === 1)) {
        return room.role + ' needs a complete connected Split Inventory matching Peripheral Validation.';
      }
      // Read runtime status after activation. An idle Webex device may omit LocalInstance.
      if (index) {
        room.standby = await session.validation.standby();
        if (!room.standby) return room.role + ' needs access to Standby Control.';
      }
      const sharing = await session.validation.sharing();
      room.previewUnknown = sharing === 'Preview unknown';
      if (sharing !== 'Off' && !room.previewUnknown) return room.role + ' needs confirmed idle presentation and preview readings.';
    },
    verified(events, warning) {
      const completed = new Set();
      for (const { index, phase, state } of events) {
        if (state !== 'complete' && state !== 'verified') continue;
        completed.add(index + ':' + phase);
        design.deployment.push(role(index) + ' · ' + phase);
        if (phase === 'startup' && state === 'verified') rooms[index].started = true;
      }
      if (rooms.some((room, i) => !room.version || !completed.has(i + ':staging') || !completed.has(i + ':preflight'))) {
        throw new Error('Incomplete Deployment evidence.');
      }
      design.registered = !warning;
      return createValidation(design);
    },
  };
}

async function codecResult(session, room, experience) {
  const serial = await session.readIdentity();
  if (!serial) return { status: 'Unavailable', observed: 'Cannot read the identity of ' + room.role + '.' };
  if (normalizeSerial(serial) !== normalizeSerial(room.serial)) {
    return { status: 'Failed', observed: room.role + ' serial number does not match the installation.' };
  }
  const [platform, software, mode] = await Promise.all([
    session.validation.platform(), session.checkInstallerSoftware(), session.readExperience(),
  ]);
  if (!platform || !software.version || !mode) {
    return { status: 'Unavailable', observed: 'Codec readings unavailable on ' + room.role + '.' };
  }
  if (codecModel(platform) !== room.model || software.version !== room.version || mode !== experience) {
    return { status: 'Failed', observed: room.role + ' model, RoomOS version or software experience has changed.' };
  }
  return { status: 'Passed', observed: [serial, room.model, software.version].join(' · ') };
}

async function macroResult(session, design, index) {
  const role = design.rooms[index].role;
  const [running, macros] = await Promise.all([session.runtimeRunning(), session.readMacroInventory()]);
  if (running == null || !macros) return { status: 'Unavailable', observed: 'Macro readings unavailable on ' + role + '.' };
  if (!running) return { status: 'Failed', observed: 'Macro runtime stopped on ' + role + '.' };
  if (index) {
    const standby = await session.validation.standby();
    if (!standby) return { status: 'Unavailable', observed: 'Standby Control unavailable on ' + role + '.' };
    if (standby !== design.rooms[index].standby) return { status: 'Failed', observed: role + ' Standby Control does not match Split.' };
  }
  const expected = design.roles[index ? 'node' : 'primary'];
  if (!matchesInventory(macros, expected)) {
    return { status: 'Failed', observed: 'Check the installed macros and their activation on ' + role + '.' };
  }
  for (const name of expected.modules) {
    const file = await session.readMacro(name);
    if (typeof file?.source !== 'string') return { status: 'Unavailable', observed: 'Cannot read ' + name + ' on ' + role + '.' };
    if (file.active !== (name === expected.entry) ||
        await fingerprint(file.source) !== design.files[name]) {
      return { status: 'Failed', observed: name + ' could not be verified on ' + role + '.' };
    }
  }
  for (const name of expected.generated) {
    const file = await session.readMacro(name);
    const baseline = design.rooms[index].generated?.[name];
    if (!baseline || !file) return { status: 'Unavailable', observed: 'Cannot compare ' + name + ' on ' + role + '.' };
    if (await generatedFingerprint(name, file) !== baseline ||
        (name === 'DWS_State' && savedRoomState(file) !== 'Split')) {
      return { status: 'Failed', observed: name + ' could not be verified on ' + role + '.' };
    }
  }
  return { status: 'Passed', observed: expected.entry + ' running. Installed files match the deployment.' };
}

export function validationAccess(design, { api, connect, credentials, token }) {
  const cloud = design.workflow === 'Cloud';
  return {
    clear() { credentials = undefined; },
    async sample(signal, progress = () => {}) {
      if (cloud) {
        if (!design.orgId || !token() || (await api.accountDetails(signal)).orgId !== design.orgId) throw new Error('Check Webex access');
      } else if (!credentials) throw new Error('Sign in');
      const results = {};
      const sessions = [];
      try {
        for (const phase of phases) {
          signal.throwIfAborted();
          await progress(phase, results);
          for (const [i, room] of design.rooms.entries()) {
            signal.throwIfAborted();
            const row = results[room.role] ??= {};
            if (phase === 'Codec') {
              try {
                if (cloud && !sameWebexTarget(await api.deviceDetails(room.deviceId, signal), {
                  id: room.deviceId, serial: room.serial, host: room.host, model: room.model, softwareExperience: room.softwareExperience,
                })) {
                  row.Codec = { status: 'Failed', observed: room.role + ' changed in Webex. Check the selected device.' };
                  continue;
                }
                const session = cloud ? openWebexCodec(api, room.deviceId, signal) :
                  await openCodecSession(connect, { ...credentials, host: room.host }, { enableDeployment: true, signal });
                sessions[i] = session;
                signal.addEventListener('abort', session.close, { once: true });
                row.Codec = await codecResult(session, room, design.experience);
              } catch (error) {
                signal.throwIfAborted();
                if (cloud && (!token() || error?.cause === 429)) throw error;
                row.Codec = { status: 'Unavailable', observed: 'Cannot connect to ' + room.role + '.' };
              }
            } else if (row.Codec.status !== 'Passed') {
              row[phase] = { status: 'Blocked', observed: 'Verify the Codec first.' };
            } else if (phase === 'Macros') {
              row.Macros = await macroResult(sessions[i], design, i);
            } else {
              const signals = sessions[i].validation;
              const [inventory, cameras] = await Promise.all([signals.inventory(), signals.cameras()]);
              row.Peripherals = peripheralResult(room, inventory, cameras);
              if (!i) {
                const devices = await sessions[i].readPeripherals();
                const registered = devices?.some(d => d.type === 'ControlSystem' &&
                  normalizeSerial(d.serial || d.id || '') === normalizeSerial(design.switchSerial));
                results.Switch = registered ? { status: 'Passed', observed: 'Registered' }
                  : { status: 'Warning', observed: 'Switch registration could not be confirmed on the Primary.' };
              }
            }
          }
        }
        signal.throwIfAborted();
        if (cloud && !token()) throw new Error('Check Webex access');
        results.Switch ??= { status: 'Blocked', observed: 'Verify the Primary Codec first.' };
        return results;
      } finally {
        for (const session of sessions) if (session) {
          signal.removeEventListener('abort', session.close);
          session.close();
        }
      }
    },
  };
}
