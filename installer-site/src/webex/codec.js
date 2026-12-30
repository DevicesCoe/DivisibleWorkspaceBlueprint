import { stageManualAudio, validateWebexCatalyst } from './validation.js';
import { peripheralStatusNames } from './peripheral-status.js';
import { codecOperations, minimumRoomOs } from '../device.js';

export const deploymentCommands = Object.freeze([
  'Macros.Log.Get', 'Macros.Macro.Get', 'Macros.Macro.Save', 'Macros.Macro.Activate',
  'Macros.Macro.Deactivate', 'Macros.Runtime.Restart',
]);

export const deploymentStatus = Object.freeze([
  'SystemUnit.Hardware.Module.SerialNumber', 'SystemUnit.PrimaryPlatformExperience', 'SystemUnit.ProductPlatform',
  'SystemUnit.Software.Version', 'SystemUnit.Software.OptionKeys.AVIntegrator', 'SystemUnit.State.NumberOfActiveCalls',
  ...[1, 2, 3].map((index) => 'Video.Input.Connector[' + index + '].Connected'),
]);

export const postDeploymentStatus = Object.freeze([
  'Conference.Presentation.Mode', 'Conference.Presentation.LocalInstance[*].SendingMode',
]);

const baseline = new Set(['HttpClient.Mode', 'HttpClient.AllowInsecureHTTPS', 'Macros.Mode', 'Video.Input.CameraConfigMode']);
const installationSetting = /^(?:Audio\.(?:Output\.)?ConnectorSetup|Video\.Output\.Connector\[[12]\]\.(?:HDCPPolicy|Resolution)|Video\.Input\.Connector\[[1-3]\]\.(?:Name|CameraControl\.Mode|Visibility|PresentationSelection|InputSourceType))$/;

export function deploymentSetting(key, write = false) {
  return (!write && baseline.has(key)) || installationSetting.test(key);
}

export function postDeploymentSetting(key) {
  return key === 'Standby.Control';
}

function cloudPath(path) {
  return (Array.isArray(path) ? path : path.split(' ')).join('.').replace(/\.(\d+)(?=\.|$)/g, '[$1]');
}

function statusValue(tree, path) {
  return path.reduce((branch, key) => typeof key === 'number'
    ? (Array.isArray(branch) ? branch : [branch]).find((entry) => Number(entry?.id) === key)
    : branch?.[key], tree);
}

// Gate account changes on Webex evidence for every selected Codec.
export async function verifyWebexSoftware(api, targets, signal) {
  await Promise.all(targets.map(async ({ id }, index) => {
    const session = openWebexCodec(api, id, signal);
    try {
      const { supported } = await session.checkInstallerSoftware();
      if (supported !== true) {
        const role = index ? 'Node ' + index : 'Primary';
        throw new Error('Verify RoomOS ' + minimumRoomOs + ' or newer on the ' + role + ' Codec through Webex.');
      }
    } finally {
      session.close();
    }
  }));
}

export function openWebexCodec(api, id, signal) {
  const lifetime = new AbortController();
  const operationSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  const xapi = {
    async command(name, args, body) {
      const result = await api.command(id, cloudPath(name), args, operationSignal, body);
      // Webex returns an empty object when the last temporary macro is gone.
      if (name === 'Macros Macro Get' && args.Content === 'False' && !Object.keys(result).length) return { Macro: [] };
      return result;
    },
    config: {
      get: (path) => api.configuration(id, cloudPath(path), operationSignal),
      set: (path, value) => api.setConfiguration(id, cloudPath(path), value, operationSignal),
    },
    status: {
      async get(path) {
        const name = cloudPath(path);
        const query = name === 'Conference.Presentation.LocalInstance' ? name + '[*].SendingMode' : name;
        const status = await api.status(id, [query], operationSignal);
        return statusValue(status, Array.isArray(path) ? path : path.split(' '));
      },
    },
  };
  async function read(operation, decode = value => value) {
    try {
      operationSignal.throwIfAborted();
      return decode(await operation());
    } catch {
      operationSignal.throwIfAborted();
      return null;
    }
  }
  // Webex can acknowledge Manual in the PATCH, then report Auto again.
  // Only a confirmed, editable Auto permits the one-shot RoomOS helper.
  async function confirmG2Audio(canChange, wait) {
    const key = 'Audio.ConnectorSetup';
    let attempted = false;
    let requireApplied = false;
    const delays = [0, 1000, 2000, 4000, 8000];
    for (const delay of delays) {
      if (delay) await wait(delay, operationSignal);
      operationSignal.throwIfAborted();
      const item = await read(() => api.configurationItem(id, key, operationSignal));
      if (!item) return null;
      const applied = item.appliedConfigurationValue;
      if (applied !== undefined) requireApplied = true;
      if (item.value === 'Manual' && (!requireApplied || applied?.value === 'Manual')) return 'Manual';
      if (delay === delays.at(-1)) break;
      const configured = item.sources?.configured;
      if (!attempted && item.source === 'configured' && item.value === 'Auto' && applied?.value === 'Auto' &&
          configured?.value === 'Auto' && configured.enforced !== true && configured.editability?.isEditable === true) {
        await canChange();
        attempted = true;
        if (!await read(() => stageManualAudio(api, id, operationSignal))) return null;
      }
    }
    return null;
  }
  // One complete branch set per scoped validation connection.
  let inventory;
  const branches = () => inventory ??= api.status(id, peripheralStatusNames, operationSignal);
  return {
    close: () => lifetime.abort(),
    ...codecOperations(xapi, read, {
      enableDeployment: true,
      connected: async () => (await branches())?.Peripherals?.ConnectedDevice,
      cameraStatus: async () => (await branches())?.Cameras?.Camera,
      peripherals: () => read(() => api.readPeripherals(id, operationSignal), (devices) => devices),
    }),
    confirmG2Audio,
    setSettings: settings => api.setConfigurations(id,
      settings.map(([path, value]) => [cloudPath(path), value]), operationSignal),
    // Direct HttpClient commands are unavailable through Webex.
    catalystRequest: undefined,
    readSwitch: undefined,
    persistCatalyst: (credentials, room, expected) => validateWebexCatalyst(api, id, credentials, room, operationSignal, expected),
  };
}
