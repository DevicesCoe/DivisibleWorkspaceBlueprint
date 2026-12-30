import { basicToken, codecModel, codecModelsForExperience } from './device.js';
import { validRuntime } from './macro-source.js';
import { supportedSwitches } from './prerequisites.js';

const redacted = '[redacted]';

function macroSource(values) {
  const lines = Object.entries(values).map(([key, value]) =>
    '  ' + key + ': ' + (JSON.stringify(value) ?? 'undefined'));
  return `/*========================================================================//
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

export default {
${lines.join(',\n')}
};`;
}

function peripherals(observed, node) {
  const inventory = observed?.peripherals;
  if (!inventory) return {};
  const microphones = [...new Set(inventory.filter(({ type, serial }) => type === 'AudioMicrophone' && serial)
    .map(({ serial }) => serial))].sort();
  return {
    microphones,
    controller: inventory.find(({ role, id }) => role === 'Controller' && id && (!node?.controllerId || node.controllerId === id))?.id,
    scheduler: node?.scheduler !== 'Movable' ? undefined :
      inventory.find(({ type, role, id }) => id && (!node?.schedulerId || node.schedulerId === id) && (type === 'RoomScheduler' ||
      (type === 'TouchPanel' && ['Scheduler', 'RoomScheduler'].includes(role))))?.id,
  };
}

function nodeConfiguration(index, node, observed, teams) {
  const prefix = 'NODE' + index;
  const { controller, scheduler, microphones } = peripherals(observed, node);
  return {
    [prefix + '_HOST']: node?.host,
    [prefix + '_ALIAS']: node?.alias,
    [prefix + '_DISPLAYS']: node?.displays,
    [prefix + '_PRESENTER']: node?.presenter,
    [prefix + '_NAV_CONTROL']: controller,
    [prefix + '_NAV_SCHEDULER']: teams ? undefined : scheduler,
    [prefix + '_MICS']: node ? microphones : [],
  };
}

function displayValue(displays) {
  return displays === '2' ? 'Dual Screen' : 'Single Screen';
}

/**
 * @param {object} reviewed Room Architecture, observations and release files.
 * @param {object} [credentials] Omit to redact the preview.
 * @returns {object[]} Primary plan followed by one plan per Node.
 */
export function roomPlan({ target, room, settings, primary, nodeChecks, macroFiles }, credentials) {
  const { microphoneSource } = settings;
  const nodes = room.displays ? settings.nodes.map((node) => ({ ...node, displays: room.displays })) : settings.nodes;
  if (!validRuntime(macroFiles)) throw Error('Check the runtime files and Room Architecture.');
  const { manifest, revision } = macroFiles[0];
  // The original read-only preview has no Software Experience selector.
  const { experience = 'cisco' } = room;
  const teams = experience === 'mtr';
  const viaUsb = microphoneSource === 'usb';
  const viaAnalog = microphoneSource === 'analog';
  const microphoneSerial = microphoneSource.startsWith('ip:') ? microphoneSource.slice(3) : undefined;
  const switchPorts = room.switchModel.match(/-(\d+P)$/)?.[1];
  const portSwitchKey = switchPorts && switchPorts.slice(0, -1) + ' Port';
  const models = codecModelsForExperience(experience);
  if (!['two-way', 'three-way'].includes(room.topology) || nodes.length !== (room.topology === 'three-way' ? 2 : 1) ||
      !supportedSwitches(room.topology).some(([model]) => model === room.switchModel) ||
      !manifest.switchTypes.includes(portSwitchKey) || !manifest.experiences.includes(experience) ||
      nodes.some(node => !['1', '2'].includes(node.displays)) ||
      [primary, ...nodes.map((_, i) => nodeChecks[i]?.observed)].some(device => !models.includes(codecModel(device?.platform)))) {
    throw Error('Check the runtime files and Room Architecture.');
  }
  const reinforcement = (viaUsb || viaAnalog) && settings.reinforcement === true ? 'On' : 'Off';
  const primaryNodes = nodes.map((node) => ({ ...node, displays: displayValue(node.displays) }));
  const model = codecModel(primary.platform);
  const configuration = {
    VERSION: manifest.version,
    REVISION: revision,
    COMBINED_BANNER: true,
    TRACKING_DEBUG: false,
    NWAY: room.topology === 'three-way' ? 'Three Way' : 'Two Way',
    SWITCH_USERNAME: credentials?.switch.username ?? redacted,
    SWITCH_PASSWORD: credentials?.switch.password ?? redacted,
    MACRO_LOGIN: credentials ? basicToken(credentials.nodes) : redacted,
    SWITCH_TYPE: portSwitchKey,
    ...nodeConfiguration(1, primaryNodes[0], nodeChecks[0]?.observed, teams),
    ...nodeConfiguration(2, primaryNodes[1], nodeChecks[1]?.observed, teams),
    PRESENTER_MIC: viaUsb ? 'USB' : (viaAnalog ? 'Analog' : microphoneSerial ?? 'None'),
    PRESENTER_USB: viaUsb ? 'on' : 'off',
    PRESENTER_ANALOG: viaAnalog ? 'on' : 'off',
    PRIMARY_MICS: peripherals(primary).microphones?.filter((serial) => serial !== microphoneSerial),
    MICS_HIGH_PRI: 30,
    MICS_HIGH_NODE1: 30,
    MICS_HIGH_NODE2: 30,
    PRIMARY_DELAY: 0,
    AUTOMODE_DEFAULT: settings.automation,
    UNLOCK_PIN: credentials?.pin ?? redacted,
    PRIMARY_VLAN: '100',
    NODE1_VLAN: '200',
    NODE2_VLAN: '300',
    PLATFORM: model === 'Codec EQ' ? 'Room Kit EQ' : model ?? undefined,
    OS_MODE: teams ? 'MTR' : 'RoomOS',
    REINFORCEMENT: reinforcement,
    REINFORCEMENT_GAIN: -26,
  };

  const managed = !teams && manifest.files.some(file => file.name === 'DWS_Navigator');
  if (managed) configuration.NAV_MANAGEMENT = 'ConditionalBoot';
  const devices = [primary, ...nodeChecks.map(check => check?.observed)].flatMap(device => device?.peripherals ?? []);
  const nodeFields = nodes.map((node, i) => {
    const fields = {};
    if (!managed) return fields;
    fields.NAV_MANAGEMENT = configuration.NAV_MANAGEMENT;
    const block = Number(portSwitchKey.split(' ')[0]) / (nodes.length + 1);
    fields.BOOT_PORTS = Array.from({ length: block - 1 }, (_, port) => block * (i + 1) + port + 1).join(',');
    const prefix = 'NODE' + (i + 1) + '_';
    const inventory = nodeChecks[i]?.observed?.peripherals ?? [];
    for (const key of ['NAV_CONTROL', 'NAV_SCHEDULER']) {
      const id = configuration[prefix + key];
      const required = key === 'NAV_CONTROL' || node.scheduler === 'Movable';
      if (!id && (!required || !credentials)) continue;
      const serial = inventory.find(device => device.id === id)?.serial;
      if (credentials && (!id || !serial || !/^[A-Za-z0-9_-]+$/.test(serial) ||
          devices.filter(device => device.id?.toUpperCase() === id.toUpperCase() ||
            device.serial?.toUpperCase() === serial.toUpperCase()).length !== 1)) {
        throw Error('Check the migrating Room Navigator identities.');
      }
      fields[key + '_SERIAL'] = serial;
      configuration[prefix + key + '_SERIAL'] = serial;
    }
    return fields;
  });

  const inputName = (index) => index === 0 ? 'Audience Camera'
    : teams ? 'Disabled: Reserved Input' : (nodes.length === 1 ? 'Secondary' : nodes[index - 1].alias) + ' Audience';
  const setHdcp = model !== 'Codec Pro G2';
  const primarySettings = setHdcp ? [
    [['Video', 'Output', 'Connector', 1, 'HDCPPolicy'], 'Off'],
    [['Video', 'Output', 'Connector', 2, 'HDCPPolicy'], 'Off'],
  ] : [];
  primarySettings.push([model === 'Codec Pro' ? ['Audio', 'Output', 'ConnectorSetup'] : ['Audio', 'ConnectorSetup'], 'Manual']);
  if (model === 'Codec Pro') {
    for (const output of [1, 2]) primarySettings.push([['Video', 'Output', 'Connector', output, 'Resolution'], '1920_1080_60']);
  }
  for (let index = 0; index <= nodes.length; index += 1) {
    const input = ['Video', 'Input', 'Connector', index + 1];
    primarySettings.push(
      [[...input, 'Name'], inputName(index)],
      [[...input, 'CameraControl', 'Mode'], index ? 'Off' : 'On'],
      [[...input, 'Visibility'], 'Never'],
      [[...input, 'PresentationSelection'], 'Manual'],
    );
    if (index) primarySettings.push([[...input, 'InputSourceType'], teams ? 'camera' : 'other']);
  }
  const primaryChanges = [
    ...(managed ? ['Combine and Split restart only moving peripherals with conflicting destination IP addresses.'] : []),
    ...(setHdcp ? ['Turn off HDCP on video outputs 1 and 2.'] : []),
    ...(model === 'Codec Pro' ? ['Set video outputs 1 and 2 to 1080p60.'] : []),
    'Set Audio Connector Setup to Manual.',
    'Label input 1 Audience Camera and enable camera control.',
    ...nodes.map((_, index) =>
      'Label input ' + (index + 2) + ' ' + inputName(index + 1) +
      ', set its source type to ' + (teams ? 'Camera' : 'Other') + ', and turn off camera control.'),
    'Hide the assigned video inputs from sharing and select presentations manually.',
    'Start DWS_Core with the room state set to Split.',
    'Restart the macro runtime.',
  ];

  function runtimeFiles(scope, entry) {
    return macroFiles.filter((file) => file.scope === scope || file.scope === 'shared').map(({ name, source }) => ({
      name,
      role: name === entry ? 'Save and activate' : 'Save as inactive module',
      active: name === entry,
      ...(credentials ? { content: source } : {}),
    }));
  }

  function generated(name, values) {
    return { name, active: false, role: 'Generate and save as inactive module', content: macroSource(values) };
  }

  const primaryPlan = {
    label: 'Primary Codec',
    host: target.host,
    serial: target.serial,
    settings: primarySettings,
    changes: primaryChanges,
    macros: [
      ...runtimeFiles('primary', 'DWS_Core.js'),
      generated('DWS_Config.js', configuration),
      generated('DWS_State.js', { STATE: 'Split' }),
    ],
  };

  const nodePlans = nodes.map((node, index) => {
    const observed = nodeChecks[index]?.observed;
    const { controller, scheduler } = peripherals(observed, node);
    return {
      label: 'Node ' + (index + 1) + ' · ' + node.alias,
      host: node.host,
      serial: node.serial,
      settings: [],
      changes: ['Start DWS_Node with the room state set to Split and the selected display count.', 'Restart the macro runtime.'],
      macros: [
        ...runtimeFiles('node', 'DWS_Node.js'),
        generated('DWS_State.js', {
          VERSION: manifest.version,
          REVISION: revision,
          STATE: 'Split',
          SCREENS: displayValue(node.displays),
          NAV_CONTROL: controller,
          NAV_SCHEDULER: teams ? undefined : scheduler,
          ...nodeFields[index],
          PLATFORM: observed?.platform ?? undefined,
          OS_MODE: teams ? 'MTR' : 'RoomOS',
        }),
      ],
    };
  });
  return [primaryPlan, ...nodePlans];
}
