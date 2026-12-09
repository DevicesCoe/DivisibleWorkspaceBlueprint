import { basicToken } from './device.js';

const redacted = '[redacted]';

function macroSource(values) {
  const lines = Object.entries(values).map(([key, value]) =>
    '  ' + key + ': ' + (JSON.stringify(value) ?? 'undefined'));
  return 'export default {\n' + lines.join(',\n') + '\n};';
}

function peripherals(observed) {
  const inventory = observed?.peripherals;
  if (!inventory) return {};
  const microphones = [...new Set(inventory.filter(({ type, serial }) => type === 'AudioMicrophone' && serial)
    .map(({ serial }) => serial))];
  return {
    microphones,
    controller: inventory.find(({ role, id }) => role === 'Controller' && id)?.id,
    scheduler: inventory.find(({ role, id }) => role === 'Scheduler' && id)?.id,
  };
}

function nodeConfiguration(index, node, observed) {
  const prefix = 'NODE' + index;
  const { controller, scheduler, microphones } = peripherals(observed);
  return {
    [prefix + '_HOST']: node?.host,
    [prefix + '_ALIAS']: node?.alias,
    [prefix + '_DISPLAYS']: node?.displays,
    [prefix + '_PRESENTER']: node?.presenter,
    [prefix + '_NAV_CONTROL']: controller,
    [prefix + '_NAV_SCHEDULER']: scheduler,
    [prefix + '_MICS']: node ? microphones : [],
  };
}

export function roomPlan({ target, room, settings, primary, nodeChecks, release }, credentials) {
  const version = release.tag.replace(/^v/, '');
  const { nodes, microphoneSource } = settings;
  const viaUsb = microphoneSource === 'usb';
  const viaAnalog = microphoneSource === 'analog';
  const microphoneSerial = microphoneSource.startsWith('ip:') ? microphoneSource.slice(3) : undefined;
  const switchPorts = room.switchModel.match(/-(\d+P)$/)?.[1];
  const configuration = {
    VERSION: version,
    COMBINED_BANNER: true,
    TRACKING_DEBUG: false,
    NWAY: room.topology === 'three-way' ? 'Three Way' : 'Two Way',
    SWITCH_USERNAME: credentials?.switch.username ?? redacted,
    SWITCH_PASSWORD: credentials?.switch.password ?? redacted,
    MACRO_LOGIN: credentials ? basicToken(credentials.nodes) : redacted,
    SWITCH_TYPE: switchPorts ? 'C9K-' + switchPorts : undefined,
    ...nodeConfiguration(1, nodes[0], nodeChecks[0]?.observed),
    ...nodeConfiguration(2, nodes[1], nodeChecks[1]?.observed),
    PRESENTER_MIC: viaUsb ? 'USB' : (viaAnalog ? 'Analog' : microphoneSerial),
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
    PLATFORM: primary.platform ?? undefined,
    AUTO_DUCKING: settings.ducking ? 'On' : 'Off',
  };

  const inputName = (index) => index === 0 ? 'Audience Camera'
    : (nodes.length === 1 ? 'Secondary' : nodes[index - 1].alias) + ' Audience';
  const primarySettings = [
    [['Video', 'Output', 'Connector', 1, 'HDCPPolicy'], 'Off'],
    [['Video', 'Output', 'Connector', 2, 'HDCPPolicy'], 'Off'],
    [['Audio', 'ConnectorSetup'], 'Manual'],
  ];
  if (primary.platform === 'Codec Pro') {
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
    if (index) primarySettings.push([[...input, 'InputSourceType'], 'Other']);
  }
  const primaryChanges = [
    'Turn off HDCP on video outputs 1 and 2.',
    ...(primary.platform === 'Codec Pro' ? ['Set video outputs 1 and 2 to 1080p60.'] : []),
    'Set Audio Connector Setup to Manual.',
    'Label input 1 Audience Camera and enable camera control.',
    ...nodes.map((_, index) =>
      'Label input ' + (index + 2) + ' ' + inputName(index + 1) +
      ', set its source type to Other, and turn off camera control.'),
    'Hide the assigned video inputs from sharing and select presentations manually.',
    'Start DWS_Core with the room state set to Split.',
    'Restart the macro runtime.',
  ];

  function runtimeFiles(scope, entry) {
    return release.files.filter((file) => file.scope === scope).map(({ name, source }) => ({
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
    const { controller, scheduler } = peripherals(observed);
    return {
      label: 'Node ' + (index + 1) + ' · ' + node.alias,
      host: node.host,
      serial: node.serial,
      settings: [],
      changes: ['Start DWS_Node with the room state set to Split and the selected display count.', 'Restart the macro runtime.'],
      macros: [
        ...runtimeFiles('node', 'DWS_Node.js'),
        generated('DWS_State.js', {
          VERSION: version,
          STATE: 'Split',
          SCREENS: node.displays,
          NAV_CONTROL: controller,
          NAV_SCHEDULER: scheduler,
          PLATFORM: observed?.platform ?? undefined,
        }),
      ],
    };
  });
  return [primaryPlan, ...nodePlans];
}
