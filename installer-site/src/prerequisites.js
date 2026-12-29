import { codecModelsForExperience } from './device.js';

const repository = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint';
const controlHub = { label: 'Open Collaboration Control Hub', href: 'https://admin.webex.com/' };

export const switchModels = [
  ['C9200CX-8P', 'Catalyst 9200CX · 8 ports'],
  ['C9200CX-12P', 'Catalyst 9200CX · 12 ports'],
  ['C9200L-24P', 'Catalyst 9200L · 24 ports'],
  ['C9200-24P', 'Catalyst 9200 · 24 ports'],
  ['C9300L-24P', 'Catalyst 9300L · 24 ports'],
  ['C9300-24P', 'Catalyst 9300 · 24 ports'],
  ['C9200L-48P', 'Catalyst 9200L · 48 ports'],
  ['C9200-48P', 'Catalyst 9200 · 48 ports'],
  ['C9300L-48P', 'Catalyst 9300L · 48 ports'],
  ['C9300-48P', 'Catalyst 9300 · 48 ports'],
];

const switchConfigurationFolders = new Map([
  ['two-way', 'switch-configs/2Way'],
  ['three-way', 'switch-configs/3Way'],
]);

const wiring = {
  id: 'wiring',
  title: 'Wire the room and connect the required peripherals',
  certification: 'the room is wired and all required peripherals are connected',
  detail: 'Follow the room wiring diagram and microphone placement guidance. Check cameras, microphones, displays and control panels. Confirm the codecs meet the Blueprint’s hardware and RoomOS requirements, including the AV Integrator license on a Primary Codec EQ.',
};

const switchSetup = [
  {
    id: 'switch-usb',
    title: 'Prepare the switch USB drive',
    certification: 'I prepared the switch USB drive with the file for this Catalyst model and topology',
    detail: 'Use a 4 GB FAT32 partition. Copy the matching ciscortr.cfg to the root of the drive.',
    needsSwitchModel: true,
  },
  {
    id: 'switch-provisioning',
    title: 'Provision the Catalyst switch',
    certification: 'the Catalyst switch is provisioned and running IOS XE 17.15 or newer',
    detail: 'Start the switch with the USB drive inserted and leave the codecs off until provisioning completes. Verify IOS XE 17.15 or newer.',
    requires: ['switch-usb'],
  },
];

const schedulers = {
  id: 'schedulers',
  title: 'Connect the Scheduler Panels',
  certification: 'the Scheduler Panels are connected to the correct Catalyst ports',
  detail: 'Use the Catalyst ports specified in the wiring diagram after codec registration.',
  requires: ['registration'],
};

const switchSave = {
  id: 'switch-save',
  title: 'Save the switch configuration to startup config',
  certification: 'I saved the switch configuration to startup config',
  detail: 'On the switch, save the running configuration so the room network settings persist after restart.',
  requires: ['switch-provisioning'],
};

export function supportedSwitches(topology) {
  return topology === 'three-way' ? switchModels.slice(1) : switchModels;
}

export function switchConfigurationPath(topology, switchModel) {
  const folder = switchConfigurationFolders.get(topology);
  if (!folder || !supportedSwitches(topology).some(([model]) => model === switchModel)) return undefined;
  return folder + '/' + switchModel + '/ciscortr.cfg';
}

export function wiringDiagramFilename({ topology, switchModel, experience }, model) {
  if (!['cisco', 'mtr'].includes(experience) || !codecModelsForExperience(experience).includes(model) ||
      !switchConfigurationPath(topology, switchModel)) return undefined;
  const family = { 'Codec EQ': 'EQ', 'Codec Pro': 'G1', 'Codec Pro G2': 'G2' }[model];
  const ports = switchModel.split('-').at(-1);
  const layout = topology === 'three-way' ? '3W' : '2W';
  return layout + '-' + family + '-' + ports + (experience === 'mtr' ? '-MTR' : '') + '.pdf';
}

export function switchConfigurationPaths() {
  return [...switchConfigurationFolders.keys()].flatMap((topology) =>
    supportedSwitches(topology).map(([model]) => switchConfigurationPath(topology, model)));
}

export function prerequisites({ registration, topology, schedulerPanels, switchModel }) {
  const threeWay = topology === 'three-way';
  const nodeLabel = threeWay ? 'both Node Codecs' : 'the Node Codec';
  const cloud = registration === 'cloud';
  const referenceReadme = repository + '/blob/main/README.md';
  const wiringLink = {
    label: 'Wiring diagrams',
    href: referenceReadme + '#' + (threeWay ? 'three' : 'two') + '-way-wiring-diagrams',
  };
  const switchFile = switchConfigurationPath(topology, switchModel);
  const switchFolder = switchConfigurationFolders.get(threeWay ? 'three-way' : 'two-way');
  const switchLink = switchFile
    ? { label: 'Open ciscortr.cfg for ' + switchModel, href: repository + '/blob/main/' + switchFile }
    : { label: 'Browse switch configurations', href: repository + '/tree/main/' + switchFolder };
  const registrationSteps = [
    ...(cloud ? [{
      id: 'cloud-template',
      title: 'Create the configuration template in Collaboration Control Hub',
      certification: 'I created the baseline configuration template in Collaboration Control Hub',
      detail: 'Create the baseline settings template in Collaboration Control Hub before powering on and registering the codecs.',
      links: [controlHub],
    }] : []),
    {
      id: 'registration',
      title: 'Power on and register the codecs',
      certification: 'the Primary Codec and ' + nodeLabel + ' are powered on and registered',
      detail: cloud
        ? 'Register the Primary Codec and ' + nodeLabel + ' to their own Collaboration Control Hub workspaces.'
        : 'Register the Primary Codec and ' + nodeLabel + ' to the deployment’s call-control system.',
      requires: cloud ? ['wiring', 'switch-provisioning', 'cloud-template'] : ['wiring', 'switch-provisioning'],
      links: cloud ? [controlHub] : [],
    },
    ...(schedulerPanels ? [{ ...schedulers, links: [wiringLink] }] : []),
  ];

  const accounts = {
    id: 'node-accounts',
    title: cloud ? 'Configure the Node room accounts and access' : 'Create the local codec administrator accounts',
    certification: 'the required local Node accounts are configured and I have administrator access to the Primary Codec',
    detail: (cloud
      ? 'In Collaboration Control Hub, use Run xCommand on each Node device to create the local account. '
      : 'In each Node codec’s Web UI, create the local administrator account. ') +
      'Have administrator access for the Primary Codec ready.',
    requires: cloud ? ['baseline'] : ['registration'],
    links: cloud ? [controlHub] : [],
  };
  const baseline = {
    id: 'baseline',
    title: 'Apply the baseline settings to every codec',
    certification: 'I applied the required baseline settings to every codec',
    detail: (cloud ? 'Apply the Collaboration Control Hub template to all the codecs. ' : 'Apply the settings in each codec’s Web UI. ') +
      'Set Macros and HTTPClient Mode to On, AllowInsecureHTTPS to True, and CameraConfigMode to Auto as specified by the Blueprint.',
    requires: cloud ? ['registration'] : ['node-accounts'],
  };

  return [
    { ...wiring, links: [
      wiringLink,
      { label: 'Supported hardware', href: referenceReadme + '#supported-hardware' },
    ] },
    { ...switchSetup[0], links: [switchLink] },
    switchSetup[1],
    ...registrationSteps,
    ...(cloud ? [baseline, accounts] : [accounts, baseline]),
    switchSave,
  ];
}

export function prerequisiteDependency(item, items, confirmations, switchModel) {
  if (item.needsSwitchModel && !switchModel) return 'Select the Catalyst switch model first.';
  const missing = item.requires?.find((id) => !confirmations.has(id));
  if (!missing) return '';
  const prerequisite = items.find(({ id }) => id === missing);
  return 'Confirm “' + prerequisite.title + '” first.';
}

export function removeBlockedConfirmations(items, confirmations, switchModel) {
  for (const item of items) {
    if (prerequisiteDependency(item, items, confirmations, switchModel)) confirmations.delete(item.id);
  }
}

export function prerequisiteProgress(items, confirmations) {
  const confirmed = items.filter((item) => confirmations.has(item.id)).length;
  return {
    confirmed,
    total: items.length,
  };
}
