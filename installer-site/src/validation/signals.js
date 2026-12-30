import { isSpeaker } from './equipment.js';

// Read-only xAPI surface shared by direct sessions and Webex.
const scalar = value => value?.Value ?? value;
const list = value => Array.isArray(value) ? value : [value];

function inventory(raw) {
  if (raw == null) return null;
  const devices = [];
  for (const item of list(raw.ConnectedDevice ?? raw)) {
    const type = scalar(item?.Type);
    if (!type || !scalar(item.Status)) return null;
    if (isSpeaker({ type, name: scalar(item.Name) })) {
      const id = scalar(item.SerialNumber) || scalar(item.ID);
      if (!id) return null;
      devices.push({ type: 'Speaker', id, connected: scalar(item.Status) === 'Connected' });
      continue;
    }
    const mic = type === 'AudioMicrophone';
    if (!mic && !['RoomScheduler', 'TouchPanel'].includes(type)) continue;
    const id = scalar(mic ? item.SerialNumber : item.ID);
    const role = type === 'RoomScheduler' ? 'Scheduler' : scalar(item.Role);
    if (typeof id !== 'string' || !id.trim() || (!mic && !['Controller', 'Scheduler', 'RoomScheduler'].includes(role))) return null;
    devices.push({ id, type: mic ? 'Microphone' : role === 'Controller' ? role : 'Scheduler',
      connected: scalar(item.Status) === 'Connected' });
  }
  return devices;
}

function cameras(raw) {
  if (raw == null) return null;
  const found = [];
  for (const item of list(raw.Camera ?? raw)) {
    const connected = scalar(item?.Connected);
    if (connected === 'False' || connected === false) continue;
    if (connected !== 'True' && connected !== true) return null;
    const serial = scalar(item.SerialNumber);
    if (typeof serial !== 'string' || !serial.trim() || found.some(c => c.serial === serial)) return null;
    const model = String(scalar(item.Model) ?? '');
    const name = /Room Vision PTZ/i.test(model) ? 'Room Vision PTZ' : /PTZ 4K/i.test(model) ? 'PTZ 4K' : 'Camera';
    found.push({ serial, name, model: model.trim() });
  }
  return found;
}

export function validationSignals(xapi, read, connected = () => xapi.status.get('Peripherals ConnectedDevice'),
  cameraStatus = () => xapi.status.get('Cameras Camera')) {
  const status = (key, decode = scalar) => read(() => xapi.status.get(key), decode);
  const setting = (key, decode = scalar) => read(() => xapi.config.get(key), decode);
  return {
    inventory: () => read(connected, inventory),
    cameras: () => read(cameraStatus, cameras),
    platform: () => status('SystemUnit ProductPlatform'),
    async sharing() {
      const mode = await status('Conference Presentation Mode');
      const instances = await status('Conference Presentation LocalInstance', value =>
        value === undefined ? 'Missing' : scalar(value));
      if (mode === 'Off' && instances === 'Missing') return 'Preview unknown';
      if (instances == null || !['Off', 'Sending', 'Receiving'].includes(mode)) return null;
      const local = list(instances.LocalInstance ?? instances).map(v => scalar(v?.SendingMode));
      if (!local.every(v => ['Off', 'LocalOnly', 'LocalRemote'].includes(v))) return null;
      if (local.includes('LocalOnly')) return 'Preview';
      if (mode !== 'Sending' && local.includes('LocalRemote')) return null;
      return mode;
    },
    standby: () => setting('Standby Control', value => ['On', 'Off'].includes(scalar(value)) ? scalar(value) : null),
  };
}
