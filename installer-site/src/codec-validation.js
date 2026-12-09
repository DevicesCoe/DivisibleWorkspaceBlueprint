import { codecModel, normalizeSerial, primaryCompatibilityIssues } from './device.js';

const baseline = [
  ['Macros Mode', 'On'],
  ['HttpClient Mode', 'On'],
  ['HttpClient AllowInsecureHTTPS', 'True'],
  ['Video Input CameraConfigMode', 'Auto'],
];

function setting(path, expected, current) {
  return { path, expected, current, state: current == null ? 'unavailable'
    : String(current).toLowerCase() === expected.toLowerCase() ? 'verified' : 'mismatched' };
}

export async function inspectCodec(device, session, index, room) {
  const threeWay = room.topology === 'three-way';
  const [serial, observed, ...settings] = await Promise.all([
    session.readIdentity(), index ? session.readNodeChecks() : session.readChecks(threeWay),
    ...baseline.map(([path]) => session.readSetting(path)),
  ]);
  const issues = primaryCompatibilityIssues(index ? { ...observed, avIntegrator: null } : observed);
  if (!serial || normalizeSerial(serial) !== device.serial) {
    issues.push('The selected serial could not be confirmed.');
  }
  if (codecModel(observed.platform) !== device.model) issues.push('The observed Codec model does not match the selected model.');
  if (!/^(?:(?:room\s*os|ce)\s*)?\d+\.\d+/i.test(observed.roomOs ?? '')) issues.push('Could not verify the RoomOS version.');
  if (observed.peripherals === null || observed.macros === null) issues.push('Could not read the Codec inventory.');
  if (observed.activeCalls !== 0) issues.push('Confirm that the Codec is idle and reports its call state.');
  if (!index && (observed.videoInputs?.length !== (threeWay ? 3 : 2) || observed.videoInputs.some((input) => input !== true))) {
    issues.push('Check the required Primary Codec video inputs.');
  }
  if (!index && device.model === 'Codec EQ' && observed.avIntegrator !== true) {
    issues.push('Verify the AV Integrator option on the Primary Codec EQ.');
  }
  return { observed, settings: baseline.map(([path, expected], i) => setting(path, expected, settings[i])), issues };
}

export function codecReady(result) {
  return !result.issues.length && result.settings.every(({ state }) => state === 'verified');
}

export async function applyCodecCorrections(session, read, preview, signal) {
  const changes = preview.settings.filter(({ state }) => state === 'mismatched');
  if (!changes.length) return;
  const fresh = await read();
  const pending = fresh.settings.filter(({ state }) => state === 'mismatched');
  if (fresh.issues.length || fresh.settings.some(({ state }) => state === 'unavailable') ||
      JSON.stringify(pending) !== JSON.stringify(changes)) {
    throw new Error('Device checks changed. Read the Codec settings and review corrections again.');
  }
  for (const { path, expected } of changes) {
    if (await session.readActiveCalls() !== 0) throw new Error('The Codec is busy or call state is unavailable.');
    signal?.throwIfAborted();
    try { await session.setSetting(path.split(' '), expected); }
    catch { throw new Error('The Codec did not acknowledge the change to ' + path + '.'); }
    if (String(await session.readSetting(path)).toLowerCase() !== expected.toLowerCase()) {
      throw new Error('The Codec did not confirm ' + path + ' after writing.');
    }
  }
}
