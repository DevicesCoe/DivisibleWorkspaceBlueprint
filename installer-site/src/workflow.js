import automationDisabledIcon from './assets/automation-disabled.png';
import automationEnabledIcon from './assets/automation-enabled.png';
import ciscoLogo from './assets/cisco-logo.png';
import codecEqRear from './assets/codec-eq-rear.png';
import codecProRear from './assets/codec-pro-rear.png';
import codecProG2Rear from './assets/codec-pro-g2-rear.png';
import teamsLogo from './assets/microsoft-teams.svg';
import { expectedCatalystHostname, inspectCatalyst, persistCatalyst } from './catalyst.js';
import { codecModelsForExperience, hasRequiredPeripherals, minimumRoomOs, missingPeripherals, normalizeHost, normalizeSerial, openCodecSession } from './device.js';
import { ciscoPresenterMicrophoneOptions } from './configuration.js';
import { isSpeaker, navigatorChoices, peripheralIdentityIssues } from './validation/equipment.js';
import { deploymentSummaryTitle, mountGuide } from './validation/guide.js';
import { prepareInstallation, validationAccess } from './validation/installation.js';
import { deployRoom } from './deploy.js';
import { renderDeploymentProgress } from './deployment-progress.js';
import { setDropdownOptions } from './dropdown.js';
import { loadMainMacros } from './macro-source.js';
import { supportedSwitches, switchConfigurationPath, switchModels, wiringDiagramFilename } from './prerequisites.js';
import { inspectAccounts, provisionAccounts, reviewAccountChanges, sharedAdminUsernames, verifyExistingAccount } from './webex/accounts.js';
import { createWebexApi, sameWebexTarget } from './webex/api.js';
import { deploymentCommands, openWebexCodec, verifyWebexSoftware } from './webex/codec.js';
import { validateWebexCatalyst, validationCommands } from './webex/validation.js';
import { createWebexSession } from './webex/oauth.js';
import { wiringDiagrams } from './wiring-diagrams.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const homeStage = -2;
const choiceStage = -1;
const architectureStage = 0;
const switchPreparationStage = 1;
const readinessStage = 2;
const webexSignInStage = 3;
const accountCheckStage = 4;
const localSignInStage = 5;
const validationStage = 6;
const switchValidationStage = 7;
const configurationOptionsStage = 8;
const installationSummaryStage = 9;
const deploymentStage = 10;
const postDeploymentStage = 11;
const sharedStages = [validationStage, switchValidationStage, configurationOptionsStage, installationSummaryStage];
const stageNames = [
  'Room Architecture', 'Switch Preparation', 'Installation Readiness', 'Webex Sign-In', 'Local accounts', 'Local Sign-In',
  'Peripheral Validation', 'Switch Validation', 'Configuration Options', 'Installation Summary', 'Deployment', 'Deployment Validation',
];
export const deploymentValidationTitle = stageNames[postDeploymentStage];
const cloudAccountChoices = [
  { value: 'add-common', name: 'Add Common Account' },
  { value: 'existing', name: 'Use Existing Account' },
];
const connectAndValidateLabel = 'Connect and Validate';
const readingDevices = 'Reading devices…';
const readingWebexPeripherals = 'Reading connected peripherals from Webex…';
const screenConfigurations = [['1', 'Single Display'], ['2', 'Dual Display']];
const switchConfigurations = import.meta.glob('../../switch-configs/*/*/ciscortr.cfg', {
  eager: true, import: 'default', query: '?url&no-inline',
});
const softwareExperiences = {
  cisco: { name: 'Cisco Rooms Experience', shortName: 'Cisco Rooms', logo: ciscoLogo },
  mtr: { name: 'Microsoft Teams Rooms Experience', shortName: 'Microsoft Teams Rooms', logo: teamsLogo },
};
const codecRearImages = {
  'Codec Pro G2': codecProG2Rear,
  'Codec Pro': codecProRear,
  'Codec EQ': codecEqRear,
};
const switchPreparationTasks = [
  ['format', 'Format the USB drive', 'Back up any files you need, then format a 4 GB partition as FAT32.'],
  ['download', 'Download the switch configuration', 'Use the configuration for the selected Catalyst switch and room count.'],
  ['copy', 'Copy ciscortr.cfg to the USB drive', 'Put it at the root of the FAT32 partition and keep the filename exactly ciscortr.cfg.'],
  ['eject', 'Safely eject the USB drive'],
  ['insert', 'Insert the USB drive into the front USB port on the Catalyst switch', 'Use a factory-fresh switch and leave it powered off while inserting the drive.'],
  ['power', 'Power on the Catalyst switch', 'Keep the Codecs powered off while the switch configures itself.'],
  ['wait', 'Wait for first boot', 'This will take 6 minutes. Do NOT power off the switch until the blueprint installation is complete.'],
];
const readinessChecks = [
  {
    id: 'wiring',
    title: 'I confirm the deployment is connected according to the selected design.',
    detail: 'The Divisible Workspace Blueprint requires that codecs, peripherals and displays follow the documented connections to ensure a consistent experience.',
    requirement: 'Confirm that the room is installed and wired according to the selected diagram.',
  },
  {
    id: 'codec-registration',
    title: 'Power on and register your Codecs.',
    detail: 'Ensure all Codecs are fully registered to your desired infrastructure and are running the required software before continuing.',
  },
  {
    id: 'primary-presenter-tracking',
    title: 'Configure Presenter Tracking in the primary room',
    detail: 'The Divisible Workspace Blueprint provides automated triggering of presenter tracking when in combined mode.',
  },
  {
    id: 'node-presenter-tracking',
    title: '(Optional) Configure Presenter Tracking in node rooms',
    detail: 'Presenter tracking will be unavailable in the node rooms until configured.',
    optional: true,
  },
  {
    id: 'room-schedulers',
    title: '(Optional) Connect / Pair Room Schedulers.',
    detail: 'Connect schedulers you wish to be able to migrate to the switch. Standalone, Direct, or LAN paired navigators will not be migrated during combine mode.',
    mtrDetail: 'If you’re deploying Microsoft Teams Room schedulers, configure them in Standalone mode on separate LAN connections.',
    optional: true,
  },
];
const defaultRoom = () => ({
  topology: '', switchModel: '', experience: '', registration: '', displays: '',
});
const defaultReadiness = (roomCount = 2) => ({
  codecModels: Array(roomCount).fill(''),
  checked: 0,
  optionalChecks: new Set(),
});
const role = (i) => i ? 'Node ' + i : 'Primary Codec';
const signInStates = {
  unchecked: ['Not checked', '–'],
  checking: ['Checking…', '…'],
  ready: ['Verified', '✓'],
  'action-needed': ['Verified, disconnected', '!'],
  unavailable: ['Failed', '×'],
};
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function renderVerificationStatus(status, state, label) {
  const [text, symbol] = signInStates[state];
  const indicator = el('span', symbol, 'codec-sign-in-indicator');
  indicator.setAttribute('aria-hidden', 'true');
  status.replaceChildren(indicator, document.createTextNode(label ?? text));
  status.dataset.state = state;
}

function switchResultTable(caption, rows, columns = []) {
  const table = el('table', '', 'codec-sign-in-statuses');
  if (columns.length) table.append(el('caption', caption, 'sr-only'));
  const header = table.createTHead().insertRow();
  if (columns.length) {
    for (const column of columns) {
      const heading = el('th', column);
      heading.scope = 'col';
      header.append(heading);
    }
  } else {
    const heading = el('th', caption);
    heading.colSpan = rows[0].length;
    header.append(heading);
  }
  const body = table.createTBody();
  for (const [label, ...values] of rows) {
    const row = body.insertRow();
    const heading = el('th', label);
    heading.scope = 'row';
    row.append(heading);
    for (const value of values) row.insertCell().append(value);
  }
  return table;
}

function label(text, field, { required = false } = {}) {
  const node = el('label');
  const caption = el('span', text);
  if (required) field.required = true;
  node.append(caption, field);
  return node;
}

function select(options, value) {
  const node = el('select');
  setDropdownOptions(node, options, value);
  return node;
}

function input(type = 'text', value = '') {
  const node = el('input');
  node.type = type;
  node.value = value;
  node.autocomplete = 'off';
  node.spellcheck = false;
  if (type === 'password') node.maxLength = 255;
  return node;
}

function svgNode(tag, attributes) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function roomDiagram(roomCount) {
  const diagram = svgNode('svg', { viewBox: '0 0 98 52', class: 'architecture-room-diagram', 'aria-hidden': 'true' });
  diagram.append(svgNode('rect', { x: 2.5, y: 2.5, width: 93, height: 47, rx: 4 }));
  for (let room = 1; room < roomCount; room += 1) {
    const x = 2.5 + 93 * room / roomCount;
    diagram.append(svgNode('line', { x1: x, x2: x, y1: 3, y2: 49 }));
  }
  return diagram;
}

function switchDiagram(portCount) {
  const diagram = svgNode('svg', { viewBox: '0 0 138 42', class: 'architecture-switch-diagram', 'aria-hidden': 'true' });
  diagram.append(svgNode('rect', { x: 1.5, y: 1.5, width: 135, height: 39, rx: 4 }));
  const columns = portCount / 2;
  const pitch = Math.min(10, 126 / columns);
  const firstPort = (138 - (columns - 0.2) * pitch) / 2;
  for (const y of [10, 24]) {
    for (let port = 0; port < columns; port += 1) {
      const x = firstPort + port * pitch;
      diagram.append(svgNode('path', {
        class: 'switch-port', d: 'M0 0h8v5h-1.5v2h-5v-2h-1.5z',
        transform: 'translate(' + x + ' ' + y + ') scale(' + pitch / 10 + ' 1)',
      }));
    }
  }
  return diagram;
}

function displayDiagram(count) {
  const diagram = svgNode('svg', { viewBox: '0 0 98 52', class: 'architecture-room-diagram', 'aria-hidden': 'true' });
  const positions = count === '2' ? [4, 52] : [25];
  for (const x of positions) {
    diagram.append(svgNode('rect', { x, y: 10, width: 42, height: 27, rx: 3 }),
      svgNode('path', { d: 'M' + (x + 21) + ' 37v6m-9 0h18' }));
  }
  return diagram;
}

function microphoneIcon(source) {
  const paths = {
    none: 'M22 12a10 10 0 1 1-20 0a10 10 0 0 1 20 0M5 5l14 14',
    usb: 'M12 22V4m-3 3 3-3 3 3M5 12v2a3 3 0 0 0 3 3h4m7-7v2a3 3 0 0 1-3 3h-4M3 10h4v2H3zM17 8h4v2h-4z',
    analog: 'M6 7V3m4 4V3M5 7h6v3a3 3 0 0 1-6 0V7zm3 6v3a4 4 0 0 0 8 0v-3m-2 0h4V9h-4z',
  };
  const icon = svgNode('svg', {
    viewBox: '0 0 24 24', class: 'configuration-microphone-icon', 'aria-hidden': 'true',
  });
  icon.append(svgNode('path', { d: paths[source] }));
  return icon;
}

function platformLogo(source, { className = 'architecture-platform-logo', alt = '' } = {}) {
  const image = el('img', '', className);
  image.src = source;
  image.alt = alt;
  return image;
}

function optionGroup(title, name, options, selected, { grid = false, description, onChange } = {}) {
  const group = el('fieldset', '', 'architecture-group');
  const choices = el('div', '', 'architecture-segments');
  if (grid) choices.classList.add('architecture-segments-grid');
  group.append(el('legend', title));
  if (description) group.append(el('p', description, 'architecture-group-description'));
  group.append(choices);
  for (const { value, name: optionName, description, visual, disabled = false } of options) {
    const radio = input('radio', value);
    radio.name = name;
    radio.id = name + '-' + encodeURIComponent(value);
    radio.disabled = disabled;
    radio.checked = !disabled && selected === value;
    radio.required = !disabled;
    radio.className = 'sr-only';
    if (onChange) radio.addEventListener('change', () => { if (!radio.disabled && radio.checked) onChange(value, radio.id); });
    const option = el('label', '', 'architecture-option');
    const content = el('span', '', 'architecture-option-content');
    const optionTitle = el('span', optionName, 'architecture-option-title');
    optionTitle.id = radio.id + '-title';
    radio.setAttribute('aria-labelledby', optionTitle.id);
    content.append(optionTitle);
    if (description) {
      const detail = el('span', description, 'architecture-option-description');
      detail.id = radio.id + '-description';
      content.append(detail);
      radio.setAttribute('aria-describedby', detail.id);
    }
    option.append(radio);
    if (visual) option.append(visual);
    option.append(content);
    choices.append(option);
  }
  return group;
}

function link(text, url) {
  const node = el('a', text);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

function detailList(rows) {
  const details = el('dl');
  for (const [title, value] of rows) {
    const field = el('div');
    const description = el('dd');
    description.append(value);
    field.append(el('dt', title), description);
    details.append(field);
  }
  return details;
}

function list(items) {
  const node = el('ul', '', 'discovery-list');
  node.append(...items.map((item) => el('li', item)));
  return node;
}

const minimumPasswordLength = 8;
const maximumPasswordLength = 255;

function passwordControl({ newAccount = false, caption = 'Password', secretName = 'password' } = {}) {
  const password = input('password');
  password.autocomplete = newAccount ? 'new-password' : 'current-password';
  password.maxLength = maximumPasswordLength;
  const control = el('div', '', 'password-control');
  const field = el('div', '', 'password-control-field');
  field.append(label(caption, password, { required: true }));
  const reveal = el('button', '', 'password-reveal');
  reveal.type = 'button';
  reveal.setAttribute('aria-label', 'Show ' + secretName);
  reveal.setAttribute('aria-pressed', 'false');
  reveal.title = 'Show ' + secretName;
  const eye = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  eye.append(svgNode('path', { d: 'M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6z' }),
    svgNode('circle', { cx: 12, cy: 12, r: 2.7 }));
  reveal.append(eye);
  reveal.addEventListener('click', () => {
    const visible = password.type === 'password';
    password.type = visible ? 'text' : 'password';
    const action = (visible ? 'Hide ' : 'Show ') + secretName;
    reveal.setAttribute('aria-label', action);
    reveal.setAttribute('aria-pressed', String(visible));
    reveal.title = action;
    password.focus({ preventScroll: true });
  });
  field.append(reveal);
  control.append(field);
  return { control, password };
}

function credentialFields(container, labelText, defaults, options) {
  const group = el('fieldset', '', 'codec-settings');
  group.append(el('legend', labelText));
  container.append(group);
  return credentialInputs(group, defaults, options);
}

function credentialInputs(container, { username: defaultUsername = '', password: defaultPassword = '', newAccount = false } = {},
  { clearPassword = true } = {}) {
  const username = input('text', defaultUsername);
  username.maxLength = 127;
  username.autocomplete = newAccount ? 'off' : 'username';
  const { control, password } = passwordControl({ newAccount });
  password.value = defaultPassword;
  const fields = el('div', '', 'configuration-fields');
  fields.append(label('Username', username, { required: true }), control);
  let validateNewAccount;
  if (newAccount) {
    const confirmation = passwordControl({ newAccount, caption: 'Confirm password', secretName: 'password confirmation' });
    confirmation.password.value = defaultPassword;
    password.minLength = minimumPasswordLength;
    username.dataset.accountRequirement = 'Enter a username.';
    password.dataset.accountRequirement = 'Enter a password.';
    confirmation.password.dataset.accountRequirement = 'Confirm the password.';
    fields.classList.add('new-account-credentials');
    fields.append(confirmation.control);
    validateNewAccount = () => {
      const name = username.value.trim();
      username.setCustomValidity(username.value && (!name || name.includes(':')) ? 'Enter a valid username.' : '');
      password.setCustomValidity(password.value && password.value.length < minimumPasswordLength
        ? `Use a password with at least ${minimumPasswordLength} characters.` : '');
      confirmation.password.setCustomValidity(confirmation.password.value && confirmation.password.value !== password.value
        ? 'Passwords must match.' : '');
      return accountFieldIssues(fields);
    };
    fields.addEventListener('input', validateNewAccount);
    validateNewAccount();
  }
  container.append(fields);
  return () => {
    const [issue] = validateNewAccount?.() ?? [];
    if (issue) throw new Error(issue);
    const result = { username: username.value.trim(), password: password.value };
    if (!newAccount && clearPassword) password.value = '';
    return result;
  };
}

function accountFieldIssues(container) {
  return [...container.querySelectorAll('[data-account-requirement]:invalid')].map((field) =>
    field.validity.valueMissing ? field.dataset.accountRequirement : field.validationMessage);
}

function credentialCard(container, title) {
  const card = el(title ? 'section' : 'div', '', 'local-account-card common-credential-card');
  if (title) {
    const heading = el('h3', title);
    heading.id = 'common-credential-heading';
    card.setAttribute('aria-labelledby', heading.id);
    card.append(heading);
  }
  container.append(card);
  return card;
}

function commonCredentialCard(container, title, defaults, options) {
  return credentialInputs(credentialCard(container, title), defaults, options);
}

function codecAccountCard(device, index, status) {
  const card = el('section', '', 'local-account-card');
  const header = el('div', '', 'local-account-card-header');
  const title = el('div', '', 'local-account-device-title');
  const heading = el('h3', device?.name || role(index));
  heading.id = 'local-account-codec-' + index;
  const labels = [heading.id];
  if (device?.name) {
    const codecRole = el('p', role(index), 'local-account-role');
    codecRole.id = heading.id + '-role';
    labels.unshift(codecRole.id);
    title.append(codecRole);
  }
  card.setAttribute('aria-labelledby', labels.join(' '));
  title.append(heading);
  header.append(title);
  if (status) header.append(status);
  const details = [device?.product, device?.host, device?.serial, device?.softwareVersion].filter(Boolean);
  card.append(header);
  if (details.length) card.append(el('p', details.join(' · '), 'local-account-device-meta'));
  return card;
}

const peripheralColumns = ['Peripheral', 'Role', 'Type', 'Serial number'];

function peripheralInventoryData(peripherals) {
  if (peripherals == null) {
    return { message: peripherals === null ? 'Peripheral inventory unavailable.' : 'Connect to the Codec to see its peripherals.' };
  }

  const controller = peripherals.filter(({ type, role }) => type === 'TouchPanel' && role === 'Controller');
  const scheduler = peripherals.filter(({ type, role }) => type === 'RoomScheduler' ||
    (type === 'TouchPanel' && (role === 'Scheduler' || role === 'RoomScheduler')));
  const navigatorTypes = new Map([['TableStand', 'Table Stand'], ['WallMount', 'Wall Mount']]);
  const navigatorRows = [['Controller', controller], ['RoomScheduler', scheduler]].flatMap(([role, navigators]) =>
    navigators.map(({ model, serial }) => ({
      type: navigatorTypes.get(model) ?? 'Unavailable',
      role,
      serial: serial || 'Unavailable',
    })));
  const microphones = peripherals.filter(({ type }) => type === 'AudioMicrophone');
  const speakers = peripherals.filter(isSpeaker);
  const cameras = peripherals.filter(({ type }) => ['Camera', 'SpeakerTrack', 'SpeakerTracker'].includes(type));
  const groups = [['Room Navigator', navigatorRows]];
  for (const [category, devices] of [['Camera', cameras], ['Microphone', microphones], ['Speaker', speakers]]) {
    groups.push([category, devices.map(({ name, serial }) => ({ type: name || category, serial: serial || 'Unavailable' }))]);
  }
  const populated = groups.filter(([, rows]) => rows.length);
  return populated.length ? { groups: populated } : { message: 'No connected peripherals to display.' };
}

function peripheralInventoryView(codecRole, { message, groups }) {
  if (message) return el('p', message);
  const table = el('table', '', 'codec-peripherals');
  table.setAttribute('aria-label', codecRole + ' peripherals');
  const header = el('tr');
  for (const label of peripheralColumns) {
    const column = el('th', label);
    column.scope = 'col';
    header.append(column);
  }
  const head = el('thead');
  head.append(header);
  table.append(head);

  for (const [category, rows] of groups) {
    const body = el('tbody');
    const label = el('th', category);
    label.scope = 'rowgroup';
    label.rowSpan = rows.length;
    for (const { type, role, serial } of rows) {
      const row = el('tr');
      row.append(el('td', role), el('td', type), el('td', serial));
      body.append(row);
    }
    body.firstElementChild.prepend(label);
    table.append(body);
  }

  return table;
}

export function mountWorkflow({ root, rail, actions, openResources, connect, allowSwitchSave = false, allowCloud = true,
  onExit, loadLocalCodecDetails, loadMacros = loadMainMacros, onStage, onInstallationStart, simulation }) {
  let active = false;
  let stage = architectureStage;
  let reportedStage;
  let mode;
  let busy;
  let notice = '';
  let failed = false;
  let room = defaultRoom();
  let switchPreparationChecked = 0;
  let readiness = defaultReadiness();
  let inventory;
  let webexProfile;
  let signingInToWebex = false;
  let localDraft = [];
  let localScope = [];
  let query = '';
  let assignments = [];
  let showRequirements = false;
  let accounts;
  let accountUsernameDraft = '';
  let accountPasswordDraft = '';
  let existingAccountUsername = '';
  let cloudAccountChoice = 'add-common';
  let signInCredentials;
  let retrySignInCredentials;
  let accountSelectionConfirmed = false;
  let usernames = [];
  let accountMessages = [];
  let sessions = [];
  let signInResults = [];
  let codecCredentials;
  let cloudPeripherals = [];
  let equipment = [];
  let peripheralsConfirmed = false;
  let peripheralsValidated = false;
  let confirmedOptions;
  let switchResult;
  let switchCredentials;
  let switchRetryCredentials;
  let switchSavePending = false;
  let deployment;
  let updateDeployment;
  let deploymentProgress;
  let microphoneGridObserver;
  let validation, guide;
  const useLocalWebex = import.meta.env.BLUEPRINT_LOCAL_WEBEX && location.origin === 'http://localhost:5180';
  const webex = !allowCloud ? { clear() {}, cancelSignIn() {}, accessToken() {} } : createWebexSession(import.meta.env.VITE_WEBEX_CLIENT_ID, (reason) => {
    if (!active || mode !== 'cloud') return;
    if (stage >= deploymentStage) {
      guide?.expire();
      return;
    }
    busy?.abort();
    busy = undefined;
    clearScope();
    clearWebexProfile();
    inventory = undefined;
    if (stage > webexSignInStage) stage = webexSignInStage;
    notice = reason;
    failed = true;
    render();
  });
  const api = createWebexApi(webex, { local: useLocalWebex, validationTemplate: import.meta.env.BLUEPRINT_VALIDATION });
  const count = () => room.topology === 'three-way' ? 3 : 2;
  const availableCodecModels = () => codecModelsForExperience(room.experience);
  const codecModelsSelected = () => {
    const availableModels = availableCodecModels();
    return readiness.codecModels.length === count() && readiness.codecModels.every((model) => availableModels.includes(model));
  };
  const accountChoiceComplete = () => Boolean(accounts) && accountSelectionConfirmed &&
    (cloudAccountChoice === 'add-common' || sharedAdminUsernames(accounts).includes(existingAccountUsername));
  const selectedScreenConfiguration = () => screenConfigurations.find(([value]) => value === room.displays)?.[1];
  const switchPreparationComplete = () => switchPreparationChecked === switchPreparationTasks.length;
  const pendingReadinessChecks = () => readinessChecks.slice(readiness.checked).filter(check => !check.optional);
  const cloudScope = () => assignments.map((id) => inventory?.devices.find((device) => device.id === id));
  const scope = () => mode === 'cloud' ? cloudScope() : localScope;
  const workflowStages = () => [...(mode === 'cloud' ? [webexSignInStage, accountCheckStage] : [localSignInStage]), ...sharedStages];
  const route = () => {
    const planningStages = [homeStage, architectureStage, switchPreparationStage, readinessStage, choiceStage];
    return [...planningStages, ...workflowStages(), deploymentStage, postDeploymentStage];
  };
  const codecsVerified = () => sessions.length === count() && sessions.every(Boolean);
  const reviewedPeripherals = (index) => mode === 'cloud' ? cloudPeripherals[index] : signInResults[index]?.peripherals;
  const completeScope = () => {
    const selected = cloudScope();
    return selected.length === count() &&
      selected.every((device, index) => device?.selectable && device.model === readiness.codecModels[index]) &&
      ['id', 'serial', 'host'].every((key) => new Set(selected.map((device) => device[key])).size === count());
  };
  const peripheralIdentityProblems = () => peripheralIdentityIssues(Array.from({ length: count() }, (_, i) => reviewedPeripherals(i)));
  const peripheralRequirementsMet = () => (mode === 'cloud' ? completeScope() : codecsVerified()) &&
    Array.from({ length: count() }, (_, i) => reviewedPeripherals(i)).every(hasRequiredPeripherals) && !peripheralIdentityProblems().length;

  function clearSwitch() {
    switchResult = undefined;
    switchCredentials = undefined;
    switchRetryCredentials = undefined;
    switchSavePending = false;
  }

  function clearPeripheralValidation({ preserveConfirmation = false } = {}) {
    if (!preserveConfirmation) {
      peripheralsConfirmed = false;
      equipment = [];
    }
    peripheralsValidated = false;
    confirmedOptions = undefined;
    clearSwitch();
  }

  function disconnect({ preserveConfirmation = false } = {}) {
    const connected = sessions;
    sessions = [];
    connected.forEach((session) => session?.close());
    localScope = [];
    signInResults = [];
    codecCredentials = undefined;
    retrySignInCredentials = undefined;
    clearPeripheralValidation({ preserveConfirmation });
  }

  function resetEvidence() {
    accounts = undefined;
    accountUsernameDraft = '';
    accountPasswordDraft = '';
    existingAccountUsername = '';
    cloudPeripherals = [];
    cloudAccountChoice = 'add-common';
    signInCredentials = undefined;
    accountSelectionConfirmed = false;
    accountMessages = [];
    usernames = [];
    disconnect();
  }

  function clearScope() {
    assignments = [];
    localScope = [];
    localDraft = [];
    resetEvidence();
  }

  function clearWebexProfile() {
    webexProfile?.controller.abort();
    webexProfile = undefined;
  }

  function resetRoute({ keepWebex = false } = {}) {
    if (keepWebex) webex.cancelSignIn();
    else webex.clear();
    clearScope();
    clearWebexProfile();
    inventory = undefined;
    query = '';
    deployment = undefined;
    updateDeployment = undefined;
    deploymentProgress = undefined;
    guide?.close();
    validation?.access.clear();
    guide = validation = undefined;
    showRequirements = false;
    mode = undefined;
    notice = '';
    failed = false;
  }

  function end({ keepWebex = false } = {}) {
    active = false;
    microphoneGridObserver?.disconnect();
    microphoneGridObserver = undefined;
    busy?.abort();
    busy = undefined;
    resetRoute({ keepWebex });
    stage = architectureStage;
    reportedStage = undefined;
    root.hidden = true;
    rail.hidden = true;
    actions.hidden = true;
    root.replaceChildren();
    rail.replaceChildren();
    actions.replaceChildren();
  }

  function button(text, action, { disabled = false, primary = false, danger = false } = {}) {
    const node = el('button', text, danger ? 'restart-button' : (primary ? 'primary' : ''));
    node.type = 'button';
    node.disabled = disabled || Boolean(busy);
    node.addEventListener('click', action);
    return node;
  }

  async function run(text, operation, { focus = false } = {}) {
    if (busy || !active) return;
    const controller = new AbortController();
    busy = controller;
    failed = false;
    notice = text;
    render(focus);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (busy !== controller) return;
      notice = error instanceof Error && error.name === 'Error' ? error.message : 'The operation could not be completed. Check the connection and retry.';
      failed = true;
    } finally {
      if (busy === controller) {
        busy = undefined;
        render(false);
      }
    }
  }

  function canContinuePast(index, done) {
    if (index === choiceStage) return Boolean(mode);
    return done[index];
  }

  function canVisit(index, done) {
    const path = route();
    const position = path.indexOf(index);
    return position >= 1 && path.slice(1, position).every((step) => canContinuePast(step, done));
  }

  function showStage(index) {
    retrySignInCredentials = undefined;
    notice = '';
    failed = false;
    showRequirements = false;
    if (index !== accountCheckStage) accountPasswordDraft = '';
    stage = index;
    window.scrollTo(0, 0);
    if (stage === webexSignInStage && webex.accessToken()) {
      void run(readingDevices, readWebexDevices, { focus: true });
      return;
    }
    if (stage === validationStage && mode === 'cloud' && completeScope()) {
      void run(readingWebexPeripherals, refreshPeripherals, { focus: true });
      return;
    }
    if (stage === accountCheckStage && completeScope() && !busy) {
      accounts = undefined;
      void run('Reading local accounts…', async (signal) => {
        const targets = cloudScope();
        await verifyWebexSoftware(api, targets, signal);
        const checked = await inspectAccounts(api, targets, signal);
        signal.throwIfAborted();
        accounts = checked;
        if (cloudAccountChoice === 'existing') {
          const common = sharedAdminUsernames(accounts);
          if (!common.includes(existingAccountUsername)) {
            existingAccountUsername = '';
            accountSelectionConfirmed = false;
            signInCredentials = undefined;
          }
          if (!common.length) cloudAccountChoice = 'add-common';
        }
        notice = '';
      }, { focus: true });
      return;
    }
    render(true);
  }

  function nextStage() {
    const path = route();
    const position = path.indexOf(stage);
    return position < 0 ? undefined : path[position + 1];
  }

  function advance() {
    if (busy || !active) return;
    const next = nextStage();
    if (next === undefined) return;
    if (stage === validationStage) peripheralsValidated = peripheralRequirementsMet();
    if (canVisit(next, completion())) {
      if (stage === configurationOptionsStage) {
        const form = root.querySelector('#configuration-options');
        const fields = form.elements;
        const selectedTileText = (name) => {
          const tile = form.querySelector('input[name="' + name + '"]:checked').closest('label');
          return Array.from(tile.querySelectorAll('.architecture-option-title, .architecture-option-description'),
            ({ textContent }) => textContent).join(' · ');
        };
        confirmedOptions = {
          microphone: selectedTileText('dedicated-presenter-mic'),
          reinforcement: selectedTileText('local-reinforcement'),
          automation: selectedTileText('default-camera-automation'),
          aliases: Array.from({ length: count() - 1 }, (_, index) => fields.namedItem('room-alias-' + (index + 1)).value.trim()),
          microphoneSource: fields.namedItem('dedicated-presenter-mic').value,
          reinforce: fields.namedItem('local-reinforcement').value === 'yes',
          automationMode: fields.namedItem('default-camera-automation').value,
          pin: fields.namedItem('configuration-pin').value,
        };
      }
      showStage(next);
      return;
    }
    highlightRequirements();
  }

  function highlightRequirements() {
    showRequirements = true;
    const summary = root.querySelector('#required-steps');
    if (summary) {
      updateRequirements(summary);
      summary.focus();
    }
  }

  function openDeployment() {
    if (!active || busy || stage !== installationSummaryStage) return;
    const done = completion();
    const deploymentCredentials = mode === 'cloud' ? signInCredentials?.[0] : codecCredentials;
    if (!canVisit(installationSummaryStage, done) || !deploymentCredentials || !switchCredentials) return;
    codecCredentials = deploymentCredentials;
    done[installationSummaryStage] = true;
    const devices = scope().map(({ host, serial }, index) => ({ host, serial, model: readiness.codecModels[index] }));
    deployment = {
      done,
      state: 'ready',
      activationHistory: new Map(),
      runtime: {},
      switchResult,
      saveSwitch: switchSavePending,
      webexTargets: mode === 'cloud' ? cloudScope() : undefined,
      reviewed: {
        target: devices[0],
        room: { ...room },
        settings: {
          nodes: devices.slice(1).map((device, index) => ({ ...device, ...equipment[index + 1], alias: confirmedOptions.aliases[index] })),
          microphoneSource: confirmedOptions.microphoneSource,
          automation: confirmedOptions.automationMode,
          reinforcement: confirmedOptions.reinforce,
        },
        equipment,
        primary: { platform: devices[0].model, peripherals: reviewedPeripherals(0) },
        nodeChecks: devices.slice(1).map(({ model }, index) => ({ observed: { platform: model, peripherals: reviewedPeripherals(index + 1) } })),
      },
    };
    // Release the earlier sign-in sockets. Deployment opens scoped connections and handles runtime restarts.
    const signedIn = sessions;
    sessions = [];
    signedIn.forEach((session) => session.close());
    showStage(deploymentStage);
  }

  async function beginDeployment() {
    if (!active || busy || stage !== deploymentStage || deployment.state === 'verified') return;
    const controller = new AbortController();
    const { signal } = controller;
    const attempt = deployment;
    busy = controller;
    attempt.state = 'running';
    attempt.number = (attempt.number ?? 0) + 1;
    if (attempt.number === 1 && !simulation) {
      attempt.onValidated = onInstallationStart?.({
        topology: room.topology, experience: room.experience, displays: room.displays,
        switchModel: room.switchModel, codecModels: readiness.codecModels, workflow: mode,
      });
    }
    attempt.events = new Map();
    attempt.switchEvent = undefined;
    attempt.warning = undefined;

    function report(event) {
      if (busy !== controller || signal.aborted) return;
      onStage?.({ stage: stageNames[deploymentStage], phase: event.phase, attempt: attempt.number });
      if (event.subject === 'switch') {
        attempt.switchEvent = event;
        attempt.current = event;
        if (event.state === 'warning') attempt.warning = event.detail;
      } else {
        const key = event.index + ':' + event.phase;
        const previous = attempt.events.get(key);
        attempt.current = { ...event, evidence: event.evidence ?? previous?.evidence };
        attempt.events.set(key, attempt.current);
      }
      updateDeployment?.();
    }

    report({ index: 0, label: role(0), phase: 'preflight', state: 'running',
      detail: loadMacros === loadMainMacros || simulation ? 'Loading the runtime macros from main.' : 'Loading the local runtime macros.' });
    render(false);
    try {
      const macroFiles = await loadMacros(signal, attempt.runtime);
      const webexTargets = attempt.webexTargets;
      if (webexTargets) {
        report({ index: 0, label: role(0), phase: 'preflight', state: 'running', detail: 'Checking Webex Deployment access for the selected Codecs.' });
        for (const [index, selected] of webexTargets.entries()) {
          if (!sameWebexTarget(await api.deviceDetails(selected.id, signal), selected)) {
            throw new Error(role(index) + ' changed in Webex. Review the device selection before deploying.');
          }
          const needsHelper = index === 0 && (attempt.saveSwitch || selected.model === 'Codec Pro G2');
          const commands = needsHelper ? [...new Set([...deploymentCommands, ...validationCommands])] : deploymentCommands;
          const available = await api.commandSchema(selected.id, commands, signal);
          const missing = commands.filter((name) => !Object.hasOwn(available, name));
          if (missing.length) throw new Error(role(index) + ' does not expose these Deployment commands through Webex: ' + missing.join(', ') + '.');
        }
      }
      const installation = await prepareInstallation({
        reviewed: attempt.reviewed, macroFiles, switchResult: attempt.switchResult, targets: webexTargets,
        orgId: webexTargets ? (await api.accountDetails(signal)).orgId : undefined,
        wiring: wiringDiagramFilename(room, readiness.codecModels[0]), simulated: Boolean(simulation),
      });
      const result = await deployRoom({
        prepareValidation: installation.preflight,
        reviewed: { ...attempt.reviewed, macroFiles },
        credentials: { nodes: codecCredentials, switch: switchCredentials, pin: confirmedOptions.pin },
        switchResult: attempt.switchResult,
        saveSwitch: attempt.saveSwitch,
        cloud: Boolean(webexTargets),
        activationHistory: attempt.activationHistory,
        open: (device, index, openingSignal) => webexTargets
          ? openWebexCodec(api, webexTargets[index].id, openingSignal)
          : openCodecSession(connect, { ...codecCredentials, host: device.host }, { enableDeployment: true, signal: openingSignal }),
        signal,
        onProgress: report,
      });
      if (busy !== controller) return;
      attempt.state = result.state;
      if (result.state === 'verified') {
        const run = installation.verified(attempt.events.values(), attempt.warning);
        validation = prepareGuide(run, !webexTargets ? codecCredentials : undefined);
        validation.onValidated = attempt.onValidated;
        codecCredentials = signInCredentials = switchCredentials = switchRetryCredentials = undefined;
        confirmedOptions.pin = undefined;
        attempt.runtime = undefined;
        clearScope();
        clearWebexProfile();
        inventory = undefined;
      }
    } catch (error) {
      if (busy !== controller || signal.aborted) return;
      report({ index: 0, label: role(0), phase: 'preflight', state: 'failed', detail: error.message });
      attempt.state = 'failed';
    } finally {
      if (busy === controller) {
        busy = undefined;
        render(false);
      }
    }
  }

  function continueToPostDeployment() {
    if (!active || busy || stage !== deploymentStage || deployment.state !== 'verified') return;
    deploymentProgress = completion().slice(0, postDeploymentStage);
    deployment = undefined;
    showStage(postDeploymentStage);
  }

  function restartInstallation() {
    confirmAction('Start over?', [
      'You’ll return to Home. Your room choices, device selections, and verification progress will be cleared.',
      'The installer will close any Codec connections and clear sign-in information from this session.',
      'Changes already applied to Codecs or the Catalyst switch will stay in place.',
    ], () => {
      end();
      onExit();
    }, { cancelLabel: 'Keep going', confirmLabel: 'Start over', danger: true });
  }

  function completion() {
    if (stage >= postDeploymentStage) {
      return deploymentProgress ? [...deploymentProgress, false] : [];
    }
    if (stage === deploymentStage) return [...deployment.done.slice(0, deploymentStage), deployment.state === 'verified', false];
    const cloud = mode === 'cloud';
    const verified = codecsVerified();
    const readyForDeployment = cloud ? accountChoiceComplete() && Boolean(signInCredentials) : verified;
    const optionsComplete = stage === configurationOptionsStage
      ? Boolean(root.querySelector('#configuration-options')?.matches(':valid'))
      : Boolean(confirmedOptions);
    return [
      Boolean(room.topology && room.experience && room.switchModel) && codecModelsSelected() && Boolean(selectedScreenConfiguration()),
      switchPreparationComplete(),
      codecModelsSelected() && !pendingReadinessChecks().length,
      cloud && Boolean(webex.accessToken() && completeScope()),
      cloud && accountChoiceComplete(),
      verified,
      peripheralsConfirmed && peripheralsValidated,
      switchResult?.state === 'verified' && readyForDeployment,
      optionsComplete && readyForDeployment,
      false,
    ];
  }

  function chooseWorkflow(picked) {
    if (!canVisit(choiceStage, completion())) return;
    if (mode !== picked) {
      resetRoute({ keepWebex: picked === 'cloud' && mode === undefined });
      mode = picked;
      room.registration = mode === 'cloud' ? 'cloud' : 'premise';
    }
    advance();
  }

  function workflowChoice() {
    const cards = el('div', '', 'workflow-choices');
    for (const [value, title, description, footnote, illustration] of [
      [
        'cloud', 'Cloud Workflow',
        'Sign in to Collaboration Control Hub to select Codecs and check local administrator accounts.',
        'For Cloud or Edge for Devices', cloudIcon('workflow-card-icon'),
      ],
      [
        'local', 'Local Workflow',
        'Enter the Codec addresses and sign in directly with local administrator credentials.',
        'For On Premise, Cloud or Edge for Devices', machineStackIcon(),
      ],
    ]) {
      if (value === 'cloud' && !allowCloud) continue;
      const card = button('', () => chooseWorkflow(value));
      card.className = 'workflow-choice';
      const visual = el('span', '', 'workflow-choice-visual');
      const heading = el('span', title, 'workflow-choice-title');
      const detail = el('span', description, 'workflow-choice-description');
      const note = el('span', footnote, 'workflow-choice-footnote');
      const arrow = el('span', '→', 'workflow-choice-arrow');
      heading.id = 'workflow-' + value + '-title';
      detail.id = 'workflow-' + value + '-description';
      note.id = 'workflow-' + value + '-footnote';
      card.setAttribute('aria-labelledby', heading.id);
      card.setAttribute('aria-describedby', detail.id + ' ' + note.id);
      visual.setAttribute('aria-hidden', 'true');
      arrow.setAttribute('aria-hidden', 'true');
      visual.append(illustration);
      card.append(visual, heading, detail, note, arrow);
      cards.append(card);
    }
    root.append(cards);
  }

  function confirmAction(title, lines, action, {
    cancelLabel = 'Cancel', confirmLabel = 'Confirm', confirmClass = 'primary', danger = false, choices, content, wide = false, acknowledgment,
  } = {}) {
    const dialog = el('dialog', '', 'workflow-dialog');
    if (wide) dialog.classList.add('workflow-dialog-wide');
    const form = el('form');
    form.method = 'dialog';
    const heading = el('h2', title);
    const actions = el('div', '', choices?.length > 1 ? 'dialog-role-choices' : 'page-actions');
    const cancel = ['cancel', cancelLabel, false];
    const options = choices ? [...choices, cancel] : [cancel, ['confirm', confirmLabel]];
    const checkbox = acknowledgment && input('checkbox');
    for (const [value, text, primary = true, detail] of options) {
      const control = el('button', text, primary ? (danger ? 'restart-confirm' : confirmClass) : '');
      if (detail) {
        control.classList.add('replacement-option');
        control.replaceChildren(el('span', text), el('strong', detail));
      }
      control.value = value;
      control.autofocus = value === 'cancel';
      if (checkbox && value !== 'cancel') {
        control.disabled = true;
        checkbox.addEventListener('change', () => { control.disabled = !checkbox.checked; });
      }
      actions.append(control);
    }
    const description = content ?? list(lines);
    description.id = 'workflow-dialog-description';
    form.append(heading, description);
    if (checkbox) {
      const row = el('label', '', 'check-row');
      row.append(checkbox, el('span', acknowledgment));
      form.append(row);
    }
    form.append(actions);
    dialog.setAttribute('aria-label', title);
    dialog.setAttribute('aria-describedby', description.id);
    dialog.append(form);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (active && dialog.returnValue && dialog.returnValue !== 'cancel' && (!checkbox || checkbox.checked)) action(dialog.returnValue);
    }, { once: true });
    root.append(dialog);
    dialog.showModal();
  }

  function replacementSummary(entries) {
    const comparison = el('dl', '', 'role-replacement');
    for (const [label, device] of entries) {
      const entry = el('div');
      entry.append(el('dt', label), el('dd', device.name));
      comparison.append(entry);
    }
    return comparison;
  }

  function architectureSummaryRows() {
    return [
      ['Number of rooms', room.topology ? (count() === 3 ? 'Three rooms' : 'Two rooms') : 'Pending'],
      ['Software Experience', softwareExperiences[room.experience]?.name ?? 'Pending'],
      ['Screen Configuration', selectedScreenConfiguration() || 'Pending'],
      ['Catalyst switch', room.switchModel || 'Pending'],
    ];
  }

  function architectureSummary() {
    const summary = el('section', '', 'workflow-architecture-summary');
    const heading = el('h2', 'Selected Room Architecture');
    heading.id = 'workflow-architecture-summary-title';
    summary.setAttribute('aria-labelledby', heading.id);
    summary.append(heading, detailList(architectureSummaryRows()));
    return summary;
  }

  function architecture(panel) {
    panel.classList.add('workflow-architecture');
    const roomCountGroup = optionGroup('Number of rooms', 'room-count', [
      { value: 'two-way', name: 'Two rooms', visual: roomDiagram(2) },
      { value: 'three-way', name: 'Three rooms', visual: roomDiagram(3) },
    ], room.topology, {
      grid: true,
      onChange: (topology) => {
        room.topology = topology;
        switchPreparationChecked = 0;
        readiness = defaultReadiness(topology === 'three-way' ? 3 : 2);
        if (!supportedSwitches(topology).some(([model]) => model === room.switchModel)) room.switchModel = '';
        clearScope();
        render();
        document.getElementById('room-count-' + topology)?.focus({ preventScroll: true });
      },
    });
    roomCountGroup.classList.add('architecture-centered-options', 'architecture-diagram-options');
    panel.append(roomCountGroup);

    const experienceGroup = optionGroup('Software Experience', 'software-experience', [
      {
        value: 'cisco', name: softwareExperiences.cisco.name, visual: platformLogo(softwareExperiences.cisco.logo),
      },
      {
        value: 'mtr', name: softwareExperiences.mtr.name, visual: platformLogo(softwareExperiences.mtr.logo),
      },
    ], room.experience, {
      grid: true,
      onChange: (experience) => {
        room.experience = experience;
        readiness = defaultReadiness(count());
        inventory = undefined;
        query = '';
        clearScope();
        render();
        document.getElementById('software-experience-' + experience)?.focus({ preventScroll: true });
      },
    });
    experienceGroup.classList.add('architecture-centered-options', 'architecture-diagram-options');
    panel.append(experienceGroup);

    panel.append(codecSelection(), screenSelection());

    const compatibleSwitches = supportedSwitches(room.topology);
    const switchOptions = switchModels.map(([model]) => {
      const ports = Number(model.match(/-(\d+)P$/)[1]);
      return {
        value: model,
        name: model,
        description: ports + ' ports',
        visual: switchDiagram(ports),
        disabled: !compatibleSwitches.some(([compatibleModel]) => compatibleModel === model),
      };
    });
    const switchGroup = optionGroup('Catalyst switch', 'catalyst-switch', switchOptions, room.switchModel, {
      grid: true,
      onChange: (model) => {
        room.switchModel = model;
        switchPreparationChecked = 0;
        readiness.checked = 0;
        readiness.optionalChecks.clear();
        clearScope();
        render();
        document.getElementById('catalyst-switch-' + model)?.focus({ preventScroll: true });
      },
    });
    switchGroup.classList.add('architecture-switch-group');
    panel.append(switchGroup);
  }

  function switchTemplateUrl() {
    const path = switchConfigurationPath(room.topology, room.switchModel);
    return path && switchConfigurations['../../' + path];
  }

  function switchPreparationView(panel) {
    const steps = el('ol', '', 'switch-preparation-steps');
    const path = switchConfigurationPath(room.topology, room.switchModel);
    const downloadUrl = switchTemplateUrl();
    panel.append(el('h2', 'Prepare and start the Catalyst switch'),
      el('p', 'Check each step when you complete it.'), steps);

    for (const [index, [id, title, detail]] of switchPreparationTasks.entries()) {
      const isCurrent = Boolean(path) && index === switchPreparationChecked;
      const step = el('li', '', 'switch-preparation-step');
      const field = input('checkbox');
      field.id = 'switch-preparation-' + id;
      field.required = true;
      field.checked = index < switchPreparationChecked;
      field.disabled = !path || index > switchPreparationChecked;
      if (isCurrent) step.setAttribute('aria-current', 'step');
      field.addEventListener('change', () => {
        switchPreparationChecked = index + Number(field.checked);
        clearSwitch();
        render();
        document.getElementById(field.id)?.focus({ preventScroll: true });
      });
      const taskLabel = el('label');
      taskLabel.htmlFor = field.id;
      const caption = el('strong', id === 'download' && !downloadUrl ? 'Get the switch configuration' : title);
      caption.id = field.id + '-label';
      field.setAttribute('aria-labelledby', caption.id);
      taskLabel.append(caption);
      if (detail) {
        const description = el('span', detail, 'detail');
        description.id = field.id + '-detail';
        field.setAttribute('aria-describedby', description.id);
        taskLabel.append(description);
      }
      const row = el('div', '', 'check-row');
      row.append(field, taskLabel);
      if (id === 'download' && isCurrent && downloadUrl) {
        const download = el('a', 'Download ciscortr.cfg', 'button-link primary');
        download.href = downloadUrl;
        download.download = 'ciscortr.cfg';
        row.append(download);
      }
      step.append(row);
      steps.append(step);
    }
    if (!path) panel.append(el('p', 'Select a Catalyst switch in Room Architecture to prepare its configuration.'));
  }

  function screenSelection() {
    const options = screenConfigurations.map(([value, name]) => ({ value, name, visual: displayDiagram(value) }));
    const group = optionGroup('Screen Configuration', 'screen-configuration', options, room.displays, {
      grid: true,
      onChange: (displays) => {
        room.displays = displays;
        readiness.checked = 0;
        readiness.optionalChecks.clear();
        render();
        document.getElementById('screen-configuration-' + displays)?.focus({ preventScroll: true });
      },
    });
    group.classList.add('architecture-centered-options', 'architecture-diagram-options');
    return group;
  }

  function codecSelection() {
    const selection = el('fieldset', '', 'architecture-group');
    const block = el('div', '', 'architecture-segments architecture-codecs');
    selection.append(el('legend', 'Codecs'), block);

    const compatibleModels = availableCodecModels();
    for (let index = 0; index < count(); index += 1) {
      const options = Object.entries(codecRearImages).map(([model, source]) => {
        const image = el('img', '', 'architecture-codec-image');
        image.src = source;
        image.alt = '';
        return { value: model, name: model, visual: image, disabled: !compatibleModels.includes(model) };
      });
      const group = optionGroup(index === 0 ? 'Primary' : role(index),
        'architecture-codec-model-' + index, options, readiness.codecModels[index], {
        onChange: (model, id) => {
          readiness.codecModels[index] = model;
          readiness.checked = 0;
          readiness.optionalChecks.clear();
          clearPeripheralValidation();
          render();
          document.getElementById(id)?.focus({ preventScroll: true });
        },
      });
      group.classList.add('architecture-codec');
      block.append(group);
    }
    return selection;
  }

  function readinessStageView(panel, requirements) {
    panel.classList.add('readiness-panel');
    const diagram = el('section', '', 'readiness-diagram');
    const title = el('h2', 'Wiring diagram');
    title.id = 'readiness-diagram-title';
    diagram.setAttribute('aria-labelledby', title.id);
    diagram.append(title);

    if (codecModelsSelected() && room.switchModel) {
      const primaryModel = readiness.codecModels[0];
      const filename = wiringDiagramFilename(room, primaryModel);
      const roomCount = count() === 3 ? 'Three rooms' : 'Two rooms';
      title.textContent = [roomCount, primaryModel, room.switchModel, softwareExperiences[room.experience].name].join(' · ');

      const url = filename && wiringDiagrams['../../wire-diagrams/' + filename];
      if (url) {
        if (readiness.codecModels.some((model) => model !== primaryModel)) {
          diagram.append(el('p', 'This PDF uses the Primary Codec model throughout. Use the approved room design to confirm cabling for the mixed Codec models.', 'readiness-mixed-note'));
        }
        const canvas = el('canvas', '', 'readiness-diagram-pdf');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Wiring PDF for ' + title.textContent);
        const status = el('p', 'Loading wiring PDF…', 'readiness-diagram-placeholder');
        status.setAttribute('role', 'status');
        diagram.append(status, link('Open wiring PDF in a new tab', url));
        void import('./wiring-pdf.js')
          .then(async ({ openWiringPdf, renderWiringPdf }) => {
            if (!status.isConnected) return;
            await renderWiringPdf(canvas, url);
            if (!status.isConnected) return;
            const preview = button('View full screen', () => void openWiringPdf(url, title.textContent, preview));
            preview.className = 'readiness-diagram-preview';
            preview.setAttribute('aria-haspopup', 'dialog');
            preview.setAttribute('aria-label', 'View wiring PDF full screen');
            preview.prepend(canvas);
            status.replaceWith(preview);
          })
          .catch((error) => {
            if (!status.isConnected) return;
            console.warn('Could not render the wiring PDF preview', error);
            status.textContent = 'The preview could not load. Open the wiring PDF in a new tab.';
          });
      } else {
        diagram.append(el('p', 'There is no wiring PDF for this selection. Use the approved room design.'));
      }
    } else {
      const prompt = room.switchModel
        ? 'Choose a Codec model for each room in Room Architecture to see the wiring diagram.'
        : 'Choose a Catalyst switch in Room Architecture to see the wiring diagram.';
      diagram.append(el('p', prompt, 'readiness-diagram-placeholder'));
    }
    panel.append(diagram);

    const checks = el('ol', '', 'readiness-checks');
    function updateChecklist() {
      for (const [index, step] of Array.from(checks.children).entries()) {
        const field = step.querySelector('input');
        field.checked = field.required ? index < readiness.checked : readiness.optionalChecks.has(readinessChecks[index].id);
        field.disabled = field.required ? index > readiness.checked : pendingReadinessChecks().length > 0;
        if (index === readiness.checked && field.required) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      }
    }

    for (const [index, { id, title, detail, mtrDetail, optional }] of readinessChecks.entries()) {
      const step = el('li');
      const description = room.experience === 'mtr' && mtrDetail ? mtrDetail : detail;
      step.append(confirmationCheckbox(requirements, 'readiness-' + id, title, description, {
        required: !optional,
        onChange: (checked) => {
          if (!optional) readiness.checked = index + Number(checked);
          else if (checked) readiness.optionalChecks.add(id);
          else readiness.optionalChecks.delete(id);
          updateChecklist();
        },
      }));
      checks.append(step);
    }
    updateChecklist();
    const checklistHeading = el('header', '', 'readiness-check-heading');
    checklistHeading.append(el('h2', 'Confirm installation readiness'), el('p', 'Check each step as you complete it', 'field-note'));
    panel.append(checklistHeading, checks);
  }

  function confirmationCheckbox(requirements, id, statement, detail, { checked = false, onChange, disabled = false, required = true }) {
    const field = input('checkbox');
    field.id = id;
    field.required = required;
    field.checked = checked;
    field.disabled = disabled;
    field.addEventListener('change', () => {
      onChange(field.checked);
      const done = completion();
      renderRail(done);
      renderActions(done);
      updateRequirements(requirements);
    });
    const text = el('span', '', 'readiness-check-copy');
    const strong = el('strong', statement);
    strong.id = id + '-label';
    text.append(strong);
    field.setAttribute('aria-labelledby', strong.id);
    if (detail) {
      const description = el('span', detail, 'detail');
      description.id = id + '-detail';
      text.append(description);
      field.setAttribute('aria-describedby', description.id);
    }
    const row = el('label', '', 'check-row');
    row.append(field, text);
    return row;
  }

  function beginWebexSignIn() {
    if (!active || busy) return;
    signingInToWebex = true;
    void run('Waiting for Webex Sign-In…', async (signal) => {
      try {
        await webex.signIn();
      } finally {
        signingInToWebex = false;
      }
      signal.throwIfAborted();
      clearWebexProfile();
      clearScope();
      inventory = undefined;
      query = '';
      notice = readingDevices;
      render();
      await readWebexDevices(signal);
    });
  }

  async function readWebexDevices(signal) {
    const next = await api.inventory(room.experience, readiness.codecModels, signal);
    signal.throwIfAborted();
    const changed = cloudScope().some((old) => {
      if (!old) return false;
      const nextDevice = next.devices.find(({ id }) => id === old.id);
      return !sameWebexTarget(nextDevice, old);
    });
    inventory = next;
    if (changed) clearScope();
    notice = inventory.partial;
  }

  function webexAccountCard(panel) {
    const card = el('section', '', 'webex-account-card');
    card.setAttribute('aria-label', 'Webex account');
    const avatar = el('div', 'W', 'webex-account-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const account = el('div', '', 'webex-account-details');
    const heading = el('strong', 'Signed in to Webex');
    const summary = el('p', 'Loading account details…', 'webex-account-meta');
    summary.setAttribute('aria-live', 'polite');
    const expiryFields = el('dl', '', 'webex-account-fields');
    const controls = el('div', '', 'webex-account-actions');
    const menu = el('details', '', 'webex-account-menu');
    const menuBody = el('div', '', 'webex-account-popover');
    const signInAgain = button('Sign in again', beginWebexSignIn);
    signInAgain.hidden = true;
    const retryDetails = button('Retry account details', () => {
      clearWebexProfile();
      render();
    });
    retryDetails.hidden = true;
    const signOut = button('Sign out', () => {
      webex.clear();
      clearScope();
      clearWebexProfile();
      inventory = undefined;
      query = '';
      notice = 'Signed out of Collaboration Control Hub.';
      failed = false;
      render();
    });
    signOut.setAttribute('aria-label', 'Sign out of Collaboration Control Hub');
    menuBody.append(expiryFields, signOut);
    menu.append(el('summary', 'Account'), menuBody);
    account.append(heading, summary);
    card.append(avatar, account, controls);

    function field(list, label, value) {
      const row = el('div');
      const data = el('dd');
      data.append(value);
      row.append(el('dt', label), data);
      list.append(row);
    }

    function expiration(timestamp, options) {
      if (!Number.isFinite(timestamp)) return;
      const date = new Date(timestamp);
      if (Number.isNaN(date.getTime())) return;
      const time = el('time', date.toLocaleString(undefined, options));
      time.dateTime = date.toISOString();
      return time;
    }

    const expiry = webex.expiry();
    const clock = { hour: 'numeric', minute: '2-digit' };
    const fullDate = { ...clock, month: 'short', day: 'numeric', timeZoneName: 'short' };
    const sessionTime = expiration(expiry?.expiresAt, clock);
    if (sessionTime) {
      const deadline = el('span', 'Session expires ', 'webex-account-meta');
      deadline.append(sessionTime);
      controls.append(deadline);
    }
    const tokenTime = expiration(expiry?.tokenExpiresAt, fullDate);
    const sessionDate = expiration(expiry?.expiresAt, fullDate);
    if (tokenTime) field(expiryFields, 'Token expires', tokenTime);
    if (sessionDate && expiry.tokenExpiresAt !== expiry.expiresAt) field(expiryFields, 'Installer session expires', sessionDate);
    controls.append(signInAgain, retryDetails, menu);
    panel.append(card);

    if (!webexProfile) {
      const controller = new AbortController();
      webexProfile = { controller, result: api.accountDetails(controller.signal).catch(() => undefined) };
    }
    const { controller, result } = webexProfile;
    void result.then((details) => {
      if (controller.signal.aborted || !card.isConnected) return;
      heading.textContent = details?.name || 'Signed in to Webex';
      const summaryFields = [details?.email, details?.organization].filter(Boolean);
      const message = details?.needsAuthorization ? 'Account details need Webex authorization.'
        : details?.organizationUnavailable ? 'Organization name is unavailable.'
        : !details ? 'Account details are temporarily unavailable.' : '';
      summary.replaceChildren(el('span', summaryFields.join(' · ')));
      if (message) summary.append(el('span', message, 'webex-account-note'));
      summary.hidden = !summaryFields.length && !message;
      if (!details?.organization && details?.orgId) field(expiryFields, 'Organization ID', details.orgId);
      if (details?.name) {
        avatar.textContent = details.name.split(/\s+/).slice(0, 2).map((word) => [...word][0]).join('').toLocaleUpperCase();
      }
      if (details?.avatar) {
        const image = el('img');
        image.alt = '';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('load', () => avatar.replaceChildren(image), { once: true });
        image.src = details.avatar;
      }
      signInAgain.hidden = !details?.needsAuthorization;
      retryDetails.hidden = Boolean(details && !details.organizationUnavailable);
    });
  }

  function webexStage(panel, requirements) {
    if (!webex.accessToken()) {
      panel.append(el('p', 'Sign in to discover the Codecs in Collaboration Control Hub.'));
      const note = el('p', 'Make sure your Codecs are registered and online before proceeding. ', 'webex-readiness');
      note.append(link('Collaboration Control Hub', 'https://admin.webex.com/'));
      panel.append(note, button('Sign in to Collaboration Control Hub', beginWebexSignIn, { primary: true, disabled: !webex.configured }));
      if (!webex.configured) {
        panel.append(el('p', 'This installer address has no Webex integration configured. ' +
          'Go back to workflow selection to choose Local Workflow.'));
        panel.append(link('Open Collaboration Control Hub', 'https://admin.webex.com/'));
      }
      return;
    }
    webexAccountCard(panel);
    panel.append(button('Refresh Devices', () => void run(readingDevices, readWebexDevices)));
    if (inventory) devicePicker(panel, requirements);
  }

  function webexRequiredSteps() {
    const steps = [];
    if (!webex.accessToken()) {
      return [webex.configured ? 'Sign in to Collaboration Control Hub.'
        : 'Start over and choose Local Workflow. Webex Sign-In is unavailable at this address.'];
    }
    if (!inventory) return ['Select Refresh Devices to load the device inventory.'];
    const [primary, ...nodes] = cloudScope();
    const selectedNodes = nodes.filter((device) => device?.selectable).length;
    const missingNodes = count() - 1 - selectedNodes;
    if (!primary?.selectable) steps.push('Select a Primary Codec.');
    if (missingNodes > 0) {
      steps.push('Select ' + missingNodes + (selectedNodes ? ' more' : '') + ' Node Codec' + (missingNodes === 1 ? '.' : 's.'));
    }
    for (const model of new Set(readiness.codecModels)) {
      const required = readiness.codecModels.filter((selectedModel) => selectedModel === model).length;
      const available = inventory.devices.filter((device) => device.selectable && device.model === model).length;
      if (available < required) {
        steps.push(`Only ${available} of ${required} required ${model} devices are selectable. Check their Software Experience, online status, and xAPI access, then refresh the inventory.`);
      }
    }
    if (!steps.length && !completeScope()) steps.push('Select a different Codec for each role.');
    return steps;
  }

  function requiredSteps(panel) {
    switch (stage) {
      case architectureStage:
        return [
          ...(!room.topology ? ['Select the number of rooms.'] : []),
          ...(!room.experience ? ['Select a Software Experience.'] : []),
          ...(!codecModelsSelected() ? ['Select the installed Codec model for the Primary Codec and every Node.'] : []),
          ...(!selectedScreenConfiguration() ? ['Select a shared Screen Configuration.'] : []),
          ...(!room.switchModel ? ['Select a Catalyst switch model.'] : []),
        ];
      case switchPreparationStage:
        return switchPreparationComplete() ? [] : ['Complete each step in the Switch Preparation checklist.'];
      case readinessStage:
        return [
          ...(!codecModelsSelected() ? ['Choose a Codec model for each room in Room Architecture.'] : []),
          ...pendingReadinessChecks().map(({ title, requirement }) => requirement ?? title),
        ];
      case webexSignInStage:
        return webexRequiredSteps();
      case accountCheckStage: {
        if (!accounts) return ['Verify the RoomOS release on every selected Codec.'];
        if (accountChoiceComplete()) return [];
        const issues = accountFieldIssues(panel);
        if (issues.length) return issues;
        if (cloudAccountChoice === 'existing') return ['Validate the existing account credentials on all selected Codecs.'];
        return ['Review and apply the common account changes.'];
      }
      case localSignInStage:
        return codecsVerified() ? [] : [
          ...([...panel.querySelectorAll('input:required')].some((field) => field.validity.valueMissing)
            ? ['Complete the required Codec details and administrator credentials.'] : []),
          'Verify the software release, Software Experience, administrator access, and serial number for each Codec.',
        ];
      case validationStage: {
        const devices = scope();
        const issues = [];
        for (let i = 0; i < count(); i++) {
          const serial = devices[i]?.serial;
          const codec = serial ? role(i) + ' (' + serial + ')' : role(i);
          const missing = missingPeripherals(reviewedPeripherals(i));
          if (missing === null) issues.push('Could not read peripherals for ' + codec + '. Refresh peripherals to try again.');
          else if (missing.length) issues.push(codec + ' needs ' + missing.join(' and ') + '.');
        }
        issues.push(...peripheralIdentityProblems());
        if (issues.length) return issues;
        return peripheralsConfirmed ? [] : ['Confirm that the Codec tables list all expected peripherals.'];
      }
      case switchValidationStage:
        return [
          ...(!switchPreparationComplete() ? ['Complete the Switch Preparation checklist.'] : []),
          ...(switchResult?.state !== 'verified' ? ['Validate the running Catalyst configuration.'] : []),
        ];
      case configurationOptionsStage:
        return [...panel.querySelectorAll('[data-requirement]:invalid')].map((field) => field.dataset.requirement);
      default:
        return [];
    }
  }

  function updateRequirements(summary) {
    const panel = summary.parentElement;
    const steps = showRequirements ? requiredSteps(panel) : [];
    if (showRequirements && !steps.length && nextStage() !== undefined) {
      const done = completion();
      const path = route();
      const missing = path.slice(1, path.indexOf(nextStage())).find((index) => !canContinuePast(index, done));
      if (missing !== undefined) {
        steps.push('Complete ' + (missing === choiceStage ? 'workflow selection' : stageNames[missing]) + ' before continuing.');
      }
    }
    summary.hidden = !steps.length;
    if (steps.length) {
      const title = el('h2', stage === validationStage ? 'Invalid Peripheral Configuration' : 'Complete these required steps');
      title.id = 'required-steps-title';
      summary.replaceChildren(title, list(steps));
    }
    const accountPage = stage === accountCheckStage;
    const highlightFields = showRequirements && (!accountPage || !accountChoiceComplete());
    for (const field of panel.querySelectorAll(':required')) {
      const invalidValue = accountPage || stage === configurationOptionsStage ? !field.validity.valid : field.validity.valueMissing;
      const invalid = highlightFields && !field.disabled && invalidValue && !field.closest('details:not([open])');
      if (invalid) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    }
    for (const roleHeader of panel.querySelectorAll('[data-missing-role]')) {
      roleHeader.classList.toggle('required-role-missing', showRequirements && roleHeader.dataset.missingRole === 'true');
    }
  }

  function devicePicker(panel, requirements) {
    const visible = [...inventory.devices].sort((left, right) => Number(right.selectable) - Number(left.selectable));
    if (!visible.length) {
      panel.append(el('p', 'No online devices match the Codec models and Software Experience selected in Room Architecture. Check device registration and xAPI access in Collaboration Control Hub.'));
      return;
    }

    const search = input('search', query);
    const searchField = el('div', '', 'device-search');
    const searchHint = el('p', 'Search by name, model, Software Experience, IP address, serial number, or tag. Only codecs matching the selection are shown.', 'device-inventory-meta');
    searchHint.id = 'device-search-hint';
    search.setAttribute('aria-describedby', searchHint.id);
    searchField.append(label('Search devices', search), searchHint);
    const requiredNodes = count() - 1;
    const nodeSlots = readiness.codecModels.map((_, index) => index).slice(1);
    const roles = [{ name: 'Primary', slots: [0] }, { name: 'Node', slots: nodeSlots }];
    const picker = el('div', '', 'device-inventory');
    const columns = el('div', '', 'device-inventory-columns');
    const primaryCount = el('span');
    const nodeCount = el('span');
    columns.setAttribute('aria-live', 'polite');
    const deviceCount = el('span', '', 'device-inventory-count');
    columns.append(deviceCount, primaryCount, nodeCount);
    const rows = el('ul', '', 'device-inventory-rows');
    rows.setAttribute('aria-label', 'Video devices');
    const empty = el('p', 'No matching devices.', 'device-inventory-meta');
    picker.append(searchField, columns, rows, empty);
    panel.append(picker);

    function showDevices(focusId, focusRole) {
      const selected = cloudScope();
      const term = query.trim().toLowerCase();
      const cards = [];
      let nextFocus;
      for (const device of visible) {
        const slot = assignments.indexOf(device.id);
        const experience = softwareExperiences[device.softwareExperience];
        const searchText = [device.name, experience.name, device.product, device.serial, device.ip, ...device.tags].join(' ').toLowerCase();
        if (slot === -1 && !searchText.includes(term)) continue;

        const row = el('li', '', 'device-inventory-row');
        const details = el('div', '', 'device-inventory-details');
        const title = el('div', '', 'device-inventory-title');
        const logo = platformLogo(experience.logo, { className: 'device-experience-logo', alt: experience.name });
        title.append(logo, el('strong', device.name));
        details.append(title, el('p', [device.product, device.serial, device.ip].filter(Boolean).join(' · '), 'device-inventory-meta'));
        if (device.tags.length) details.append(el('p', device.tags.join(' · '), 'device-inventory-meta'));
        row.append(details);
        row.dataset.selectable = String(device.selectable);

        const duplicate = selected.some((other) => other && (other.serial === device.serial || other.host === device.host));
        for (const { name, slots } of roles) {
          const pressed = slots.includes(slot);
          const matchingSlots = slots.filter((index) => readiness.codecModels[index] === device.model);
          const openSlot = matchingSlots.find((index) => !assignments[index]);
          const text = pressed && slot > 0 ? role(slot) : name;
          const toggle = button(text, () => {
            function assign(index) {
              assignments = readiness.codecModels.map((_, i) => i === index
                ? (pressed ? undefined : device.id) : assignments[i]);
              resetEvidence();
              showDevices(device.id, name);
              showSelection();
              const done = completion();
              renderRail(done);
              renderActions(done);
            }

            if (pressed) assign(slot);
            else if (openSlot !== undefined) assign(openSlot);
            else if (matchingSlots.length > 1) {
              confirmAction('Replace a Node?', [], (value) => assign(Number(value)), {
                content: replacementSummary([['New Node', device]]),
                choices: matchingSlots.map((index) => [String(index), 'Replace ' + role(index), false, selected[index].name]),
              });
            } else {
              const [index] = matchingSlots;
              const roleName = index === 0 ? name : role(index);
              confirmAction('Replace ' + role(index) + '?', [], () => assign(index), {
                confirmLabel: 'Replace ' + roleName,
                content: replacementSummary([['Current ' + roleName, selected[index]], ['New ' + roleName, device]]),
              });
            }
          }, { disabled: !device.selectable || !matchingSlots.length || (!pressed && duplicate) });
          toggle.className = 'device-role-toggle';
          toggle.setAttribute('aria-pressed', String(pressed));
          toggle.setAttribute('aria-label', text + ' role for ' + device.name);
          row.append(toggle);
          if (focusId === device.id && focusRole === name) nextFocus = toggle;
        }
        row.dataset.selected = String(slot !== -1);
        cards.push(row);
      }
      const scroll = rows.scrollTop;
      rows.replaceChildren(...cards);
      rows.scrollTop = scroll;
      empty.hidden = cards.length > 0;
      const total = visible.length.toLocaleString();
      deviceCount.textContent = (cards.length === visible.length ? total : cards.length.toLocaleString() + ' of ' + total) +
        (visible.length === 1 ? ' Device' : ' Devices');
      if (focusId) (nextFocus ?? search).focus({ preventScroll: true });
    }

    function showSelection() {
      const [primary, ...nodes] = assignments;
      const assignedNodes = nodes.filter(Boolean).length;
      primaryCount.textContent = 'Primary ' + Number(Boolean(primary)) + ' of 1';
      nodeCount.textContent = (requiredNodes === 1 ? 'Node ' : 'Nodes ') + assignedNodes + ' of ' + requiredNodes;
      primaryCount.dataset.missingRole = String(!primary);
      nodeCount.dataset.missingRole = String(assignedNodes < requiredNodes);
      updateRequirements(requirements);
    }

    search.addEventListener('input', () => { query = search.value; showDevices(); });
    showDevices();
    showSelection();
  }

  function readCredentials(read, { keepForRetry = false } = {}) {
    const pair = read();
    const credentials = Array(count()).fill(pair);
    if (keepForRetry) retrySignInCredentials = credentials;
    if (!pair.username || pair.username.includes(':') || !pair.password) {
      throw new Error('Enter a valid shared administrator username and password.');
    }
    return credentials;
  }

  function takeCredentials(read, next) {
    try { next(read()); } catch (error) {
      notice = error.message;
      failed = true;
      render();
    }
  }

  function accountStage(panel, _requirements, message) {
    const intro = el('p');
    intro.append('Every codec requires a common ', el('strong', 'admin'), ' level user for the Divisible Workspace Blueprint to operate.');
    panel.append(intro);
    if (!accounts) {
      panel.append(message);
      if (!busy) panel.append(button('Retry', () => showStage(accountCheckStage)));
      return;
    }
    if (accounts.length) {
      const selected = scope();
      const cards = el('div', '', 'local-account-results');
      accounts.forEach(({ checked, accounts: users }, i) => {
        const device = selected[i];
        const state = checked ? undefined : el('span', 'Unavailable', 'local-account-state');
        if (state) state.dataset.state = 'unavailable';
        const card = codecAccountCard(device, i, state);
        card.append(el('h4', 'Local accounts' + (checked ? ' · ' + users.length : '')));
        if (!checked) {
          card.append(el('p', 'Could not read the account list. Check xAPI access in Collaboration Control Hub.', 'local-account-empty'));
        } else if (!users.length) {
          card.append(el('p', 'No active local accounts found.', 'local-account-empty'));
        } else {
          const userList = el('ul', '', 'local-account-users');
          users.forEach(({ username, roles: userRoles, rolesKnown }) => {
            const user = el('li', '', 'local-account-user');
            const details = el('div', '', 'local-account-user-details');
            details.append(el('strong', username));
            const roleText = rolesKnown ? (userRoles.length ? userRoles.join(', ') : 'No role assigned') : 'Role not verified';
            details.append(el('span', roleText, 'local-account-user-role'));
            user.append(details, el('span', 'Active', 'local-account-user-state'));
            userList.append(user);
          });
          card.append(userList);
        }
        if (accountMessages[i]) card.append(el('p', accountMessages[i], 'local-account-message'));
        cards.append(card);
      });
      panel.append(cards);
    } else if (accountMessages.length) {
      panel.append(list(accountMessages.flatMap((message, i) => message ? [role(i) + ' · ' + message] : [])));
    }

    if (accountChoiceComplete()) {
      const existing = cloudAccountChoice === 'existing';
      const prepared = el('div', '', 'local-account-prepared');
      prepared.setAttribute('role', 'status');
      prepared.append(el('strong', existing ? 'Local Admin Credentials' : 'Credentials applied'),
        el('p', existing ? 'Credentials validated on all selected Codecs.'
          : 'Local administrator account successfully added or updated on all codecs.'));
      panel.append(prepared);
      return;
    }

    const commonAccounts = sharedAdminUsernames(accounts);
    const choices = cloudAccountChoices.map((choice) => choice.value === 'existing' && !commonAccounts.length ? {
      ...choice, disabled: true, description: accounts ? 'Requires a common active account with the same credentials on all codecs.' : undefined,
    } : choice);
    const group = optionGroup('Local Admin Credentials', 'cloud-account-choice', choices, cloudAccountChoice, {
      description: 'It is recommended to use a dedicated Divisible Workspace Blueprint account to make audit logs easier to trace.',
      onChange: (value) => {
        if (sessions.length) disconnect();
        cloudAccountChoice = value;
        accountPasswordDraft = '';
        signInCredentials = undefined;
        accountSelectionConfirmed = false;
        accountMessages = [];
        usernames = [];
        notice = '';
        failed = false;
        render();
        document.getElementById('cloud-account-choice-' + value)?.focus({ preventScroll: true });
      },
    });
    group.classList.add('cloud-account-options');
    panel.append(group);

    if (cloudAccountChoice === 'existing') {
      existingAccountCredentials(panel, commonAccounts);
      return;
    }

    const read = commonCredentialCard(panel, undefined, {
      username: accountUsernameDraft, password: busy ? undefined : accountPasswordDraft, newAccount: true,
    });
    panel.append(el('p', `Use at least ${minimumPasswordLength} characters. Your Codecs may enforce additional password rules. ` +
      'Using the same username as an existing account will update the password to the one provided. Existing accounts must be active and have the Admin role.', 'field-note'));
    panel.append(button('Review account changes', () => {
      try {
        const [credential] = readCredentials(read);
        void reviewAndProvisionAccounts(cloudScope(), credential);
      } catch {
        highlightRequirements();
      }
    }, { primary: true, disabled: !completeScope() }));
  }

  function existingAccountCredentials(panel, commonAccounts) {
    if (!commonAccounts.length) return;
    const card = credentialCard(panel);
    const defaultUsername = existingAccountUsername || (commonAccounts.length === 1 ? commonAccounts[0] : '');
    const username = select(commonAccounts, defaultUsername);
    const { control, password } = passwordControl();
    username.dataset.accountRequirement = 'Select a username.';
    password.dataset.accountRequirement = 'Enter the account password.';
    const fields = el('div', '', 'configuration-fields');
    fields.append(label('Username', username, { required: true }), control);
    card.append(fields);

    const validate = button('Validate credentials', () => {
      const credential = { username: username.value, password: password.value };
      if (!completeScope() || !commonAccounts.includes(credential.username) || !credential.password) return;
      existingAccountUsername = credential.username;
      password.value = '';
      accountSelectionConfirmed = false;
      signInCredentials = undefined;
      accountMessages = [];
      void run('Validating credentials on all selected Codecs…', async (signal) => {
        const devices = cloudScope();
        const { results, verified } = await verifyExistingAccount(api, devices, credential, signal);
        signal.throwIfAborted();
        accountSelectionConfirmed = verified.every(Boolean);
        if (accountSelectionConfirmed) {
          accounts = results;
          signInCredentials = devices.map(() => credential);
          notice = '';
        } else {
          accountMessages = verified.map((ok) => ok ? '' : 'Could not verify administrator access on this Codec.');
          notice = 'Could not validate the credentials on every Codec. Review the device results and try again.';
          failed = true;
        }
      });
    }, { primary: true, disabled: true });
    function updateCredentials() {
      existingAccountUsername = username.value;
      validate.disabled = Boolean(busy) || !username.value || !password.value;
    }
    username.addEventListener('change', () => {
      password.value = '';
      updateCredentials();
    });
    password.addEventListener('input', updateCredentials);
    panel.append(validate);
  }

  async function reviewAndProvisionAccounts(targets, credential) {
    accountUsernameDraft = credential.username;
    accountPasswordDraft = credential.password;
    let changes;
    await run('Checking for existing accounts…', async (signal) => {
      const reviewed = await reviewAccountChanges(api, targets, credential.username, signal);
      signal.throwIfAborted();
      changes = reviewed;
      notice = '';
    });
    if (!changes || !active || stage !== accountCheckStage) return;

    confirmAction('Apply these local account changes?', targets.map((device, index) => {
      const action = changes[index] === 'create' ? 'Create account' : 'Update password';
      return [role(index), device.name, action + ' for ' + credential.username].join(' · ');
    }), () => void run('Applying account changes…', async (signal) => {
      accountPasswordDraft = '';
      const outcome = await provisionAccounts(api, targets, credential, changes, signal);
      signal.throwIfAborted();
      const refreshed = await inspectAccounts(api, targets, signal);
      signal.throwIfAborted();
      accounts = refreshed;
      const ready = outcome.every(({ verified }) => verified);
      accountMessages = ready ? [] : outcome.map(({ verified, message }) => verified ? '' : message);
      usernames = ready ? targets.map(() => credential.username) : [];
      signInCredentials = ready ? targets.map(() => credential) : undefined;
      accountSelectionConfirmed = ready;
      if (!ready) disconnect();
      notice = ready ? '' : 'Some account changes could not be verified. Review the device results and try again.';
    }), { confirmLabel: 'Apply account changes', wide: true });
  }

  function codecWebUiButton(index) {
    let url;
    const control = button('Open Web UI', () => {
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    }, { disabled: true });
    control.className = 'codec-web-ui-button';
    control.setAttribute('aria-label', 'Open Web UI for ' + role(index) + ' in a new tab');
    return {
      control,
      setHost(host) {
        url = undefined;
        if (host) {
          try { url = 'https://' + normalizeHost(host); }
          catch { /* Keep the button disabled until the address is valid. */ }
        }
        control.disabled = Boolean(busy) || !url;
      },
    };
  }

  function codecAddressInputs(card, index, onEdit) {
    const draft = localDraft[index];
    const host = input('text', draft?.host);
    const serial = input('text', draft?.serial);
    host.autocapitalize = 'none';
    serial.autocapitalize = 'characters';
    const remember = () => {
      localDraft[index] = { host: host.value, serial: serial.value };
      onEdit(host.value);
    };
    host.addEventListener('input', remember);
    serial.addEventListener('input', remember);
    const fields = el('div', '', 'configuration-fields');
    fields.append(label('Hostname or IP address', host, { required: true }),
      label('Expected serial number', serial, { required: true }));
    card.append(fields);
    return () => {
      let address;
      try { address = normalizeHost(host.value); }
      catch { throw new Error('Enter a valid hostname or IP address for ' + role(index) + '.'); }
      const expected = normalizeSerial(serial.value);
      if (!expected) throw new Error('Enter the expected serial number for ' + role(index) + '.');
      return { host: address, serial: expected, name: address };
    };
  }

  function readCodecAddresses(readers) {
    const targets = readers.map((read) => read());
    if (new Set(targets.map(({ host }) => host)).size !== targets.length ||
        new Set(targets.map(({ serial }) => serial)).size !== targets.length) {
      throw new Error('Each Codec needs a distinct address and serial number.');
    }
    return targets;
  }

  async function connectScope(targets, credentials, signal) {
    disconnect();
    const expectedExperience = room.experience;
    const interrupted = new Set();
    const opened = await Promise.all(targets.map(async (target, i) => {
      let session;
      try {
        session = await openCodecSession(connect, { ...credentials[i], host: target.host }, {
          signal,
          onDisconnect: () => {
            interrupted.add(i);
            if (!active || sessions[i] !== session) return;
            busy?.abort();
            busy = undefined;
            disconnect();
            signInResults[i] = { verified: false, message: 'Connection was lost. Reconnect and try again.' };
            stage = localSignInStage;
            notice = role(i) + ' disconnected. Reconnect to the selected Codecs.';
            failed = true;
            render(true);
          },
        });
        const [serial, macros, peripherals, software, experience] = await Promise.all([
          session.readIdentity(), session.readMacroInventory(), session.readPeripherals(), session.checkInstallerSoftware(),
          session.readExperience(),
        ]);
        if (signal.aborted || !serial || normalizeSerial(serial) !== target.serial) {
          session.close();
          return { message: 'Observed serial did not match the expected serial.' };
        }
        const { version: softwareVersion, supported: softwareSupported } = software;
        const evidence = { softwareVersion, softwareSupported, experience };
        if (!macros) {
          session.close();
          return { ...evidence, message: 'Serial matched, but administrator macro access could not be verified.' };
        }
        if (softwareSupported !== true) {
          session.close();
          const message = softwareSupported === false ? 'Update this Codec to RoomOS ' + minimumRoomOs + ' or newer, then reconnect.'
            : 'Could not verify the Codec’s software release. Reconnect and try again.';
          return { ...evidence, message };
        }
        if (experience !== expectedExperience) {
          session.close();
          const expected = softwareExperiences[expectedExperience].shortName;
          const message = experience
            ? `Room Architecture requires ${expected}. Use a matching Codec or review the Room Architecture selection.`
            : 'Could not verify this Codec’s Software Experience. Check the Codec and reconnect.';
          return { ...evidence, message };
        }
        return { ...evidence, session, peripherals, message: 'Software release, Software Experience, serial number, and administrator access verified.' };
      } catch {
        session?.close();
        return { message: 'Could not sign in. Check network access, certificate trust and credentials.' };
      }
    }));
    const verified = !interrupted.size && opened.every(({ session }) => Boolean(session));
    if (signal.aborted || !verified) opened.forEach(({ session }) => session?.close());
    if (signal.aborted) return;
    sessions = verified ? opened.map(({ session }) => session) : [];
    signInResults = opened.map(({ session, ...result }, i) => interrupted.has(i)
      ? { verified: false, message: 'Connection was lost. Reconnect and try again.' }
      : { ...result, verified: Boolean(session) });
    if (!verified) retrySignInCredentials = credentials;
    if (verified) codecCredentials = credentials[0];
    localScope = verified ? targets : [];
    notice = '';
    failed = !verified;
  }

  function updateSignInStatus(index, status, softwareStatus, experienceStatus, detail) {
    const result = busy ? undefined : signInResults[index];
    let state = busy ? 'checking' : 'unchecked';
    if (result?.verified) {
      state = sessions[index] ? 'ready' : 'action-needed';
    } else if (result) {
      state = 'unavailable';
    }
    renderVerificationStatus(status, state);
    const softwareSupported = result?.softwareSupported;
    if (softwareSupported === undefined) {
      renderVerificationStatus(softwareStatus, busy ? 'checking' : 'unchecked');
    } else if (softwareSupported) {
      renderVerificationStatus(softwareStatus, 'ready');
    } else {
      renderVerificationStatus(softwareStatus, 'unavailable', softwareSupported === false ? 'Below minimum' : 'Unavailable');
    }
    const experience = result?.experience;
    if (experience === undefined) {
      renderVerificationStatus(experienceStatus, busy ? 'checking' : 'unchecked');
    } else if (!experience) {
      renderVerificationStatus(experienceStatus, 'unavailable', 'Unavailable');
    } else {
      const name = softwareExperiences[experience].shortName;
      const matches = experience === room.experience;
      renderVerificationStatus(experienceStatus, matches ? 'ready' : 'unavailable', matches ? name : name + ' (mismatch)');
    }
    detail.textContent = result?.message ?? '';
    detail.dataset.state = state;
    detail.hidden = !result;
  }

  function codecCredentialDefaults() {
    const defaults = retrySignInCredentials?.[0];
    return {
      username: defaults?.username,
      password: busy ? undefined : defaults?.password,
    };
  }

  function localStage(panel) {
    const connected = sessions.length > 0;
    if (!connected) {
      panel.append(el('p', `Fill in the requested Codec details and local administrator credentials, then select ${connectAndValidateLabel}. Use Open Web UI to check that each Codec’s HTTPS certificate is trusted.`));
    }
    const showCredentials = !connected;

    const devices = scope();
    const addressReaders = [];
    const cards = el('div', '', 'local-account-results codec-credential-cards');
    const statuses = el('table', '', 'codec-sign-in-statuses');
    statuses.setAttribute('aria-label', 'Codec verification status');
    const tableHead = el('thead');
    const headings = el('tr');
    for (const title of ['Codec', 'Status', 'Software Version', 'Experience']) {
      const cell = el('th', title);
      cell.scope = 'col';
      headings.append(cell);
    }
    tableHead.append(headings);
    const statusRows = el('tbody');
    statusRows.setAttribute('aria-live', 'polite');
    statuses.append(tableHead, statusRows);
    for (let i = 0; i < count(); i += 1) {
      const device = devices[i];
      const webUi = codecWebUiButton(i);
      const editable = !connected;
      webUi.setHost(editable ? localDraft[i]?.host : device?.host);
      const details = { host: device?.host, serial: device?.serial };
      const softwareVersion = connected ? signInResults[i]?.softwareVersion : undefined;
      const card = codecAccountCard({ ...details, softwareVersion }, i, webUi.control);
      const row = el('tr');
      const roleCell = el('th', role(i));
      roleCell.scope = 'row';
      const statusCell = el('td');
      const status = el('span', '', 'local-account-state codec-sign-in-status');
      const softwareCell = el('td');
      const softwareStatus = el('span', '', 'local-account-state codec-sign-in-status');
      const experienceCell = el('td');
      const experienceStatus = el('span', '', 'local-account-state codec-sign-in-status');
      statusCell.append(status);
      softwareCell.append(softwareStatus);
      experienceCell.append(experienceStatus);
      row.append(roleCell, statusCell, softwareCell, experienceCell);
      statusRows.append(row);
      const detail = el('p', '', 'local-account-message');
      if (editable) addressReaders.push(codecAddressInputs(card, i, (host) => {
        webUi.setHost(host);
        if (!signInResults[i]) return;
        signInResults[i] = undefined;
        updateSignInStatus(i, status, softwareStatus, experienceStatus, detail);
      }));
      updateSignInStatus(i, status, softwareStatus, experienceStatus, detail);
      card.append(detail);
      cards.append(card);
    }
    panel.append(cards);
    const read = showCredentials && commonCredentialCard(panel, 'Local administrator for all Codecs', codecCredentialDefaults());

    const verification = el('section', '', 'codec-sign-in-verification');
    const heading = el('h2', 'Validate Codec Details');
    heading.id = 'codec-sign-in-verification-heading';
    verification.setAttribute('aria-labelledby', heading.id);
    const controls = el('div', '', 'actions');
    const tableScroll = el('div', '', 'codec-sign-in-table');
    tableScroll.append(statuses);
    const expected = softwareExperiences[room.experience].shortName;
    verification.append(heading, el('p', `Each Codec must run RoomOS ${minimumRoomOs} or newer, report ${expected}, match its expected serial number, and verify local administrator access.`),
      tableScroll, controls);
    panel.append(verification);

    if (connected) {
      controls.append(button('Disconnect all Codecs', () => { disconnect(); render(); }));
      return;
    }
    controls.append(button(connectAndValidateLabel, () => takeCredentials(() => {
      const credentials = readCredentials(read, { keepForRetry: true });
      const targets = readCodecAddresses(addressReaders);
      return { targets, credentials };
    }, ({ targets, credentials }) => {
      void run('Connecting to each selected Codec…', (signal) => connectScope(targets, credentials, signal));
    }), { primary: true }));
    if (import.meta.env.DEV && loadLocalCodecDetails &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      controls.append(button('Use saved codec details', () => void run('Loading saved codec details…', async (signal) => {
        const { targets, credentials } = await loadLocalCodecDetails(signal);
        signal.throwIfAborted();
        localDraft = Array.from({ length: count() }, (_, i) => targets[i] ?? localDraft[i]);
        retrySignInCredentials = Array(count()).fill(credentials);
        signInResults = [];
        notice = '';
      })));
    }
  }

  async function refreshPeripherals(signal) {
    showRequirements = false;
    const cloud = mode === 'cloud';
    const reads = cloud
      ? cloudScope().map(({ id }) => api.readPeripherals(id, signal))
      : sessions.map((session) => session.readPeripherals());
    const results = await Promise.allSettled(reads);
    signal.throwIfAborted();
    const inventories = results.map((result) => result.status === 'fulfilled' ? result.value : null);
    if (cloud) cloudPeripherals = inventories;
    else signInResults = signInResults.map((result, i) => ({ ...result, peripherals: inventories[i] }));
    clearPeripheralValidation();
    failed = inventories.length !== count() || !inventories.every(Array.isArray);
    if (cloud && results.some((result) => result.status === 'rejected' && result.reason?.cause === 403)) {
      notice = 'Webex denied access to peripheral status. Check the integration’s xAPI status scope and device permissions.';
    } else {
      notice = failed ? 'Could not read connected peripherals from every Codec. Refresh peripherals to try again.' : '';
    }
  }

  function peripheralStage(panel, requirements) {
    const cloud = mode === 'cloud';
    if (cloud || codecsVerified()) {
      panel.append(button('Refresh peripherals', () => void run(cloud ? readingWebexPeripherals : '', refreshPeripherals)));
    } else {
      panel.append(el('p', 'Verify the software release, serial number, and administrator access for each Codec at Local Sign-In.'));
    }

    const selected = scope();
    for (let i = 0; i < count(); i++) {
      const section = el('section', '', 'peripheral-validation');
      section.append(el('h2', role(i)));
      if (selected[i]?.serial) section.append(el('p', selected[i].serial));
      const inventory = reviewedPeripherals(i);
      const data = cloud && inventory === undefined ? { message: readingWebexPeripherals } : peripheralInventoryData(inventory);
      section.append(peripheralInventoryView(role(i), data));
      panel.append(section);
    }
    const confirmPeripherals = confirmationCheckbox(requirements, 'validate-peripherals', 'I confirm that all expected peripherals are correctly captured above.',
      'Ensure all peripherals have been accounted for and are correctly aligned to their respective codecs.', {
        checked: peripheralsConfirmed,
        onChange: (checked) => { peripheralsConfirmed = checked; },
      });
    confirmPeripherals.classList.add('readiness-check-row');
    panel.append(confirmPeripherals);
  }

  function switchValidationControls(panel) {
    const cloud = mode === 'cloud';
    panel.append(el('p', cloud
      ? 'Validate the running Catalyst configuration through the Primary Codec using Webex xAPI.'
      : allowSwitchSave
        ? 'Validate the running Catalyst configuration through the Primary Codec. If validation passes, the installer saves the running configuration as the startup configuration.'
        : 'Verify the running Catalyst configuration from Switch Preparation through the Primary Codec.'));
    const read = credentialFields(panel, 'Catalyst RESTCONF credentials', switchRetryCredentials, { clearPassword: false });
    const controls = el('div', '', 'actions');
    const validateSwitch = () => takeCredentials(() => {
      switchResult = undefined;
      switchCredentials = undefined;
      switchSavePending = false;
      const credentials = read();
      switchRetryCredentials = credentials;
      if (!credentials.username || credentials.username.includes(':') || !credentials.password) throw new Error('Enter the Catalyst RESTCONF username and password.');
      return credentials;
    }, (credentials) => {
      const progress = cloud ? 'Checking Catalyst running configuration through Webex…' : 'Checking Catalyst running configuration…';
      void run(progress, async (signal) => {
        const primary = sessions[0];
        let result;
        if (cloud) {
          const selected = cloudScope()[0];
          if (!sameWebexTarget(await api.deviceDetails(selected.id, signal), selected)) {
            throw new Error('The Primary Codec changed in Webex. Review the device selection before validating the switch.');
          }
          result = await validateWebexCatalyst(api, selected.id, credentials, room, signal);
        } else {
          result = await inspectCatalyst(primary, credentials, room);
        }
        signal.throwIfAborted();
        if (result.state !== 'verified') {
          switchResult = result;
          throw new Error(result.message);
        }
        if (allowSwitchSave && !cloud) {
          if (await primary.readActiveCalls() !== 0) throw new Error('The Primary Codec must be idle before saving the Catalyst configuration.');
          signal.throwIfAborted();
          notice = 'Saving and rechecking the Catalyst configuration…';
          render(false);
          result = await persistCatalyst(primary, credentials, room, result, signal);
        }
        signal.throwIfAborted();
        switchResult = result;
        if (result.state === 'verified') {
          switchCredentials = credentials;
          switchSavePending = allowSwitchSave && cloud;
        }
        switchRetryCredentials = undefined;
        notice = '';
      });
    });
    const disabled = !switchPreparationComplete() || (cloud ? !completeScope() : !sessions[0]);
    controls.append(button(cloud ? 'Validate switch' : connectAndValidateLabel, validateSwitch, { primary: true, disabled }));
    const templateUrl = switchTemplateUrl();
    controls.append(button('Load default credentials', () => {
      switchRetryCredentials = read();
      void run('Loading credentials from the switch template…', async (signal) => {
        const response = await fetch(templateUrl, { mode: 'same-origin', credentials: 'omit', signal });
        if (!response.ok) throw new Error('Could not load the switch template. Enter the credentials manually.');
        const configuration = await response.text();
        signal.throwIfAborted();
        const accounts = [...configuration.matchAll(/^username[ \t]+([^:\s]+)[ \t]+privilege[ \t]+15[ \t]+password[ \t]+0[ \t]+(\S+)[ \t]*\r?$/gm)];
        if (accounts.length !== 1) throw new Error('Could not find a default account in the switch template. Enter the credentials manually.');
        const [, username, password] = accounts[0];
        switchRetryCredentials = { username, password };
        notice = '';
      });
    }, { disabled: !templateUrl }));
    panel.append(controls);
  }

  function switchStage(panel, _requirements, status) {
    if (switchResult?.state !== 'verified') switchValidationControls(panel);
    if (switchSavePending) panel.append(el('p', 'Deployment will save the validated Catalyst configuration before applying the Blueprint.'));
    panel.append(status);
    if (switchResult?.checks) {
      function verificationBadge(matches) {
        const badge = el('span', '', 'local-account-state codec-sign-in-status');
        renderVerificationStatus(badge, matches ? 'ready' : 'unavailable', matches ? undefined : 'Mismatch');
        return badge;
      }

      const checks = switchResult.checks;
      const expectedVlans = room.topology === 'three-way' ? 'Three-Way · 100, 200, 300' : 'Two-Way · 100, 200';
      panel.append(
        switchResultTable('Switch Details', [
          ['Catalyst model', switchResult.model],
          ['Serial number', switchResult.serial],
        ]),
        switchResultTable('Catalyst configuration checks', [
          ['Hostname', expectedCatalystHostname, verificationBadge(checks.hostname)],
          ['IOS XE version', '17.15.x or later', verificationBadge(checks.iosXeVersion)],
          ['VLANs configured', expectedVlans, verificationBadge(checks.vlans)],
        ], ['Configuration', 'Expected', 'Verified']),
      );
      if (!checks.hostname) panel.append(el('p', 'Detected hostname: ' + switchResult.hostname + '.'));
    }
  }

  function navigatorOptions(form) {
    const teams = room.experience === 'mtr';
    for (let index = 0; index < count(); index++) {
      const { controllers, schedulers, attachments } = navigatorChoices(reviewedPeripherals(index), teams, index);
      const choice = equipment[index] ??= {
        controllerId: controllers.length === 1 ? controllers[0].id : '',
        schedulerId: schedulers.length === 1 ? schedulers[0].id : '',
        scheduler: !schedulers.length ? 'None' : attachments.length === 1 ? attachments[0] : '',
      };
      if (controllers.length === 1 && !schedulers.length) continue;

      const group = el('fieldset', '', 'codec-settings');
      group.append(el('legend', role(index)));
      function option(name, caption, values) {
        const field = select(values, choice[name]);
        field.dataset.requirement = 'Select ' + caption + ' for ' + role(index) + '.';
        field.addEventListener('input', () => { choice[name] = field.value; });
        const control = label(caption, field, { required: true });
        group.append(control);
        return { control, field };
      }
      if (controllers.length > 1) option('controllerId', 'Controller', controllers.map(p => p.id));
      if (schedulers.length) {
        const { field: scheduler } = option('scheduler', 'Booking Navigator', attachments);
        if (attachments.includes('Movable') && schedulers.length > 1) {
          const { control, field } = option('schedulerId', 'Migrating Booking Navigator', schedulers.map(p => p.id));
          const update = () => { control.hidden = field.disabled = scheduler.value !== 'Movable'; };
          scheduler.addEventListener('input', update);
          update();
        }
      }
      form.append(group);
    }
  }

  function configurationOptions(panel) {
    function requiredTiles(id, title, options, description, message) {
      const group = optionGroup(title, id, options, undefined, { grid: true });
      const detail = el('p', '', 'field-note');
      detail.id = id + '-description';
      detail.append(description);
      group.classList.add('configuration-option');
      group.setAttribute('aria-describedby', detail.id);
      group.dataset.requirement = message;
      group.append(detail);
      return group;
    }

    function requiredOption(id, field, control, description, message) {
      const group = el('div', '', 'configuration-option');
      const detail = el('p', description, 'field-note');
      detail.id = id + '-description';
      field.name = id;
      field.setAttribute('aria-describedby', detail.id);
      field.dataset.requirement = message;
      field.required = true;
      group.append(control, detail);
      return group;
    }

    const form = el('form');
    form.id = 'configuration-options';
    form.autocomplete = 'off';
    form.addEventListener('submit', (event) => event.preventDefault());
    const fields = el('div', '', 'configuration-fields configuration-choices');
    const automationOptions = [
      ['On', 'Automation Enabled', automationEnabledIcon],
      ['Off', 'Automation Disabled', automationDisabledIcon],
    ].map(([value, name, source]) => {
      const icon = el('img', '', 'configuration-automation-icon');
      icon.src = source;
      icon.alt = '';
      return { value, name, visual: icon };
    });
    const automation = requiredTiles('default-camera-automation', 'Camera Automation', automationOptions,
      'Sets the default for camera automation during calls when rooms are combined. Automation selects the active camera based on microphone activity.',
      'Select Automation Enabled or Automation Disabled.');
    automation.classList.add('architecture-centered-options');

    const ciscoOptions = ciscoPresenterMicrophoneOptions(reviewedPeripherals(0));
    const microphoneOptions = [
      { value: 'none', name: 'None', visual: microphoneIcon('none') },
      { value: 'usb', name: 'USB', visual: microphoneIcon('usb') },
      { value: 'analog', name: 'Analog', visual: microphoneIcon('analog') },
      ...ciscoOptions.map((option) => ({ ...option, name: option.description, description: option.name })),
    ];
    const needsAudienceMicrophone = ciscoOptions.some(({ value, disabled }) => disabled && value.startsWith('ip:'));
    const micNote = document.createDocumentFragment();
    micNote.append(
      'This selection is used to automatically switch to presenter tracking as part of camera automation.',
      el('br'),
      'Choose None if there’s no dedicated microphone.',
    );
    if (needsAudienceMicrophone) {
      micNote.append(' A Cisco Presenter Microphone requires another identified Cisco microphone for audience pickup.');
    }
    const mic = requiredTiles('dedicated-presenter-mic', 'Dedicated Presenter Microphone', microphoneOptions,
      micNote, 'Select a dedicated presenter microphone or None.');
    mic.classList.add('configuration-microphone');
    const microphoneGrid = mic.querySelector('.architecture-segments');
    microphoneGridObserver = new ResizeObserver(([{ contentRect }]) => {
      const style = getComputedStyle(microphoneGrid);
      const gap = parseFloat(style.columnGap);
      const tileWidth = parseFloat(style.getPropertyValue('--microphone-tile-width'));
      const columnsThatFit = Math.max(1, Math.floor((contentRect.width + gap) / (tileWidth + gap)));
      const rows = Math.ceil(microphoneOptions.length / columnsThatFit);
      microphoneGrid.style.setProperty('--microphone-columns', Math.ceil(microphoneOptions.length / rows));
    });
    microphoneGridObserver.observe(microphoneGrid);
    const reinforcement = requiredTiles('local-reinforcement', 'Local Reinforcement', [
      { value: 'yes', name: 'Yes', disabled: true },
      { value: 'no', name: 'No' },
    ], 'Plays the presenter microphone through the room speakers. Only available when USB or Analog is selected.',
    'Select Yes or No for Local Reinforcement.');
    const reinforcementYes = reinforcement.querySelector('input[value="yes"]');
    mic.addEventListener('input', ({ target }) => {
      reinforcementYes.disabled = target.value !== 'usb' && target.value !== 'analog';
      if (reinforcementYes.disabled) reinforcementYes.checked = false;
    });
    const { control: pinControl, password: pin } = passwordControl({ caption: 'Advanced Settings PIN', secretName: 'PIN' });
    pin.autocomplete = 'off';
    pin.inputMode = 'numeric';
    pin.pattern = '[0-9]{1,12}';
    pin.maxLength = 12;
    fields.append(
      automation, mic, reinforcement,
      requiredOption('configuration-pin', pin, pinControl,
        'Secures the advanced settings panel. The advanced settings panel allows Administrators to tweak the configuration after installation.',
        'Enter an Advanced Settings PIN of 1 to 12 digits.'),
    );
    const nodeAliases = el('div', '', 'configuration-fields');
    form.append(fields, nodeAliases);
    for (let index = 1; index < count(); index += 1) {
      const group = el('fieldset', '', 'codec-settings');
      const id = 'room-alias-' + index;
      const legend = el('legend', role(index) + ' - Room Alias');
      legend.id = id + '-label';
      const alias = input();
      alias.pattern = '.*\\S.*';
      alias.setAttribute('aria-labelledby', legend.id);
      group.append(legend, requiredOption(id, alias, alias,
        'Enter a name that users will see in the Blueprint controls, such as “Training B”.',
        'Enter a room alias for ' + role(index) + '.'));
      nodeAliases.append(group);
    }
    navigatorOptions(form);
    panel.append(form);
  }

  function installationSummaryData() {
    const filename = wiringDiagramFilename(room, readiness.codecModels[0]);
    const wiringUrl = filename && wiringDiagrams['../../wire-diagrams/' + filename];
    const readinessRows = [
      ['Switch Preparation', switchPreparationChecked + ' of ' + switchPreparationTasks.length + ' steps complete'],
      ['Room wiring', 'Confirmed'],
      ['Wiring reference', wiringUrl ? filename : 'Approved room design'],
      ['Codec registration and software', 'Confirmed'],
      ['Presenter Tracking in the primary room', 'Confirmed'],
      ...(readiness.optionalChecks.has('node-presenter-tracking') ? [['Presenter Tracking in node rooms', 'Confirmed']] : []),
      ['Room Scheduler setup', readiness.optionalChecks.has('room-schedulers') ? 'Confirmed' : 'Skipped'],
      ['Peripheral Validation', 'Confirmed'],
    ];
    if (mode === 'cloud') {
      readinessRows.push(['Local administrator accounts', cloudAccountChoices.find(({ value }) => value === cloudAccountChoice).name]);
    }
    const codecs = scope().map((device, index) => {
      const signIn = signInResults[index];
      const cloud = mode === 'cloud';
      const rows = [
        ['Codec model', readiness.codecModels[index]],
        ['Experience', softwareExperiences[cloud ? device.softwareExperience : signIn.experience]?.shortName ?? 'Unavailable'],
        ['Hostname or IP address', device.host],
        ['Serial number', device.serial],
        ['Booking Navigator', equipment[index].scheduler],
      ];
      if (cloud) rows.unshift(['Control Hub device', device.name], ['Control Hub model', device.product]);
      else rows.push(['Local Sign-In', signIn.message]);
      if (usernames[index]) rows.push(['Provisioned administrator', usernames[index]]);
      return { title: role(index), rows, inventory: peripheralInventoryData(reviewedPeripherals(index)) };
    });
    const switchRows = [
      ['Catalyst model', switchResult.model],
      ['Serial number', switchResult.serial],
      ['Hostname', switchResult.hostname],
      ['IOS XE version', switchResult.version],
      ['Room VLANs', room.topology === 'three-way' ? '100, 200, 300' : '100, 200'],
      ['Result', switchSavePending ? 'Verified. Startup configuration save is pending in Deployment.'
        : allowSwitchSave ? 'Verified and saved to startup configuration' : 'Verified (read-only)'],
    ];
    const configurationRows = [
      ['Dedicated Presenter Microphone', confirmedOptions.microphone],
      ['Local Reinforcement', confirmedOptions.reinforcement],
      ['Camera Automation', confirmedOptions.automation],
      ['Advanced Settings PIN', 'Set'],
      ...confirmedOptions.aliases.map((alias, index) => [role(index + 1) + ' room alias', alias]),
    ];
    return { readinessRows, wiringUrl, codecs, switchRows, configurationRows };
  }

  function deploymentSummary(panel) {
    panel.classList.add('installation-summary');
    function section(title, rows, heading = 'h2') {
      const block = el('section');
      block.append(el(heading, title), detailList(rows));
      return block;
    }

    const { readinessRows, wiringUrl, codecs, switchRows, configurationRows } = installationSummaryData();
    panel.append(section('Installation Readiness', readinessRows.map(([name, value]) =>
      [name, name === 'Wiring reference' && wiringUrl ? link(value, wiringUrl) : value])));

    const codecsSection = el('section');
    codecsSection.append(el('h2', 'Codecs and peripherals'));
    for (const { title, rows, inventory } of codecs) {
      const codec = section(title, rows, 'h3');
      const peripherals = el('details');
      peripherals.append(el('summary', 'Connected peripherals'), peripheralInventoryView(title, inventory));
      codec.append(peripherals);
      codecsSection.append(codec);
    }
    panel.append(codecsSection, section('Switch Validation', switchRows), section('Configuration Options', configurationRows));
  }

  function prepareGuide(run, credentials) {
    const options = simulation ? simulation(run) : {
      access: validationAccess(run.design, { api, connect, credentials, token: webex.accessToken }),
    };
    return { run, ...options, actions, confirmAction,
      exit(success) { end(); onExit(success); } };
  }

  function postDeployment(panel, heading) {
    const container = el('section');
    panel.append(container);
    guide = mountGuide(container, {
      ...validation,
      onView(progress) {
        renderRail(completion(), progress);
        const title = progress.summaryCurrent ? deploymentSummaryTitle : deploymentValidationTitle;
        panel.classList.toggle('deployment-panel', !progress.summaryCurrent);
        if (heading.textContent !== title) {
          heading.textContent = title;
          heading.focus({ preventScroll: true });
          heading.parentElement.scrollIntoView({ block: 'start' });
        }
      },
    });
  }

  function preview(run, overview = false) {
    if (!simulation || !run.design.simulated) throw new Error('Choose a simulated installation.');
    const { design } = run;
    mode = design.workflow.toLowerCase();
    room = { ...defaultRoom(), topology: design.rooms.length === 3 ? 'three-way' : 'two-way',
      displays: String(design.displays), switchModel: design.switchModel, experience: design.experience };
    validation = { ...prepareGuide(run), overview };
    deploymentProgress = Array(postDeploymentStage).fill(true);
    openView(postDeploymentStage);
  }

  const renderStage = {
    [architectureStage]: architecture,
    [switchPreparationStage]: switchPreparationView,
    [readinessStage]: readinessStageView,
    [webexSignInStage]: webexStage,
    [accountCheckStage]: accountStage,
    [localSignInStage]: localStage,
    [validationStage]: peripheralStage,
    [switchValidationStage]: switchStage,
    [configurationOptionsStage]: configurationOptions,
    [installationSummaryStage]: deploymentSummary,
    [deploymentStage]: (panel) => {
      panel.classList.add('deployment-panel');
      updateDeployment = renderDeploymentProgress(panel, deployment, Array.from({ length: count() }, (_, index) => role(index)));
    },
  };

  function cloudIcon(className) {
    const icon = svgNode('svg', { viewBox: '0 0 24 24', class: className });
    icon.append(svgNode('path', { d: 'M6.5 18a4.5 4.5 0 0 1-.45-8.98 6 6 0 0 1 11.53-1.43A5.25 5.25 0 0 1 18.25 18z' }));
    return icon;
  }

  function machineStackIcon() {
    const icon = svgNode('svg', { viewBox: '0 0 24 24', class: 'workflow-card-icon' });
    for (const y of [3, 9.5, 16]) {
      icon.append(svgNode('rect', { x: 3, y, width: 18, height: 5, rx: 1.3 }),
        svgNode('circle', { cx: 6.7, cy: y + 2.5, r: .55 }),
        svgNode('path', { d: 'M15.5 ' + (y + 2.5) + 'h2.5' }));
    }
    return icon;
  }

  function railStep(index, name, done) {
    const current = stage === index;
    const completed = index === homeStage || (index === choiceStage && !current && Boolean(mode)) || Boolean(done[index]);
    return progressItem(name, current, completed);
  }

  function progressItem(name, current, completed) {
    const item = el('li', '', 'workflow-rail-step');
    if (current) item.setAttribute('aria-current', 'step');
    if (completed) item.classList.add('step-complete');

    const row = el('span', '', 'workflow-step-row');
    const marker = el('span', completed ? '✓' : '', 'workflow-step-marker');
    marker.setAttribute('aria-hidden', 'true');
    row.append(marker, el('span', name));
    if (completed) row.append(el('span', ' Complete', 'sr-only'));
    item.append(row);
    return item;
  }

  function workflowSubmenu(title, items) {
    const submenu = el('div', '', 'workflow-submenu');
    const label = el('p', title, 'workflow-submenu-label');
    label.id = 'workflow-submenu-label';
    const pages = el('ol', '', 'workflow-submenu-pages');
    pages.setAttribute('aria-labelledby', label.id);
    pages.append(...items);
    submenu.append(label, pages);
    return submenu;
  }

  function renderRail(done, progress) {
    const steps = el('ol', '', 'workflow-track');
    steps.append(railStep(homeStage, 'Home', done));
    for (const index of [architectureStage, switchPreparationStage, readinessStage]) {
      steps.append(railStep(index, stageNames[index], done));
    }
    const workflowStep = railStep(choiceStage, 'Choose workflow', done);
    if (mode && stage !== choiceStage && !progress) {
      workflowStep.append(workflowSubmenu(mode === 'cloud' ? 'Cloud Workflow' : 'Local Workflow',
        workflowStages().map(index => railStep(index, stageNames[index], done))));
    }
    steps.append(workflowStep);
    steps.append(railStep(deploymentStage, stageNames[deploymentStage], done));
    if (progress) {
      steps.append(progressItem(deploymentValidationTitle, !progress.summaryCurrent, progress.complete));
    } else {
      steps.append(railStep(postDeploymentStage, deploymentValidationTitle, done));
    }
    steps.append(progressItem(deploymentSummaryTitle, Boolean(progress?.summaryCurrent), false));
    rail.replaceChildren(steps);
  }

  function renderActions(done) {
    if (stage === postDeploymentStage) {
      actions.replaceChildren();
      return;
    }
    if (stage === deploymentStage && deployment.state === 'verified') {
      const controls = el('div', '', 'summary-actions');
      controls.append(button('Continue', continueToPostDeployment, { primary: true }));
      actions.replaceChildren(controls);
      return;
    }
    actions.replaceChildren(button('Start over', restartInstallation, { danger: true }));
    if (stage === choiceStage) return;
    if (stage === installationSummaryStage) {
      const controls = el('div', '', 'summary-actions');
      controls.append(button('Continue', openDeployment, { primary: true, disabled: !canVisit(stage, done) }));
      actions.append(controls);
      return;
    }
    if (stage === deploymentStage) {
      if (deployment.webexTargets && !webex.accessToken()) {
        actions.append(button('Sign in to Webex', () => void run('Signing in to Webex…', async (signal) => {
          await webex.signIn();
          signal.throwIfAborted();
          notice = '';
        }), { primary: true }));
        return;
      }
      const retry = deployment.state === 'failed';
      if (deployment.state === 'ready' || retry) {
        const label = retry ? 'Retry Deployment' : 'Begin Deployment';
        const begin = button(label, () => confirmAction('Confirm Action', [], beginDeployment, {
          confirmLabel: label,
          confirmClass: 'begin-deployment',
          content: el('p', retry
            ? 'Attempt deployment again on all codecs?'
            : 'Do you want to proceed with the deployment?'),
        }));
        begin.className = 'begin-deployment';
        begin.setAttribute('aria-haspopup', 'dialog');
        actions.append(begin);
      }
      return;
    }
    if (stage === webexSignInStage && busy && signingInToWebex) {
      const cancel = button('Cancel Webex Sign-In', webex.cancelSignIn);
      cancel.disabled = false;
      actions.append(cancel);
      return;
    }
    const canGoBack = (stage === webexSignInStage || (stage === localSignInStage && !done[localSignInStage])) &&
      (mode !== 'cloud' || !webex.accessToken());
    if (canGoBack) {
      const back = button('Back to workflow selection', () => showStage(choiceStage));
      back.classList.add('workflow-back');
      actions.append(back);
    }
    const next = nextStage();
    if (next !== undefined) {
      const disabled = stage === switchPreparationStage && !canVisit(switchPreparationStage, done);
      actions.append(button('Continue', advance, { primary: true, disabled }));
    }
  }

  function render(focus = false) {
    if (!active) return;
    const done = completion();
    if (!active) return;
    microphoneGridObserver?.disconnect();
    microphoneGridObserver = undefined;
    root.replaceChildren();
    updateDeployment = undefined;
    let title = stageNames[stage];
    if (stage === choiceStage) title = 'Choose an installation workflow';
    if (reportedStage !== stage) {
      reportedStage = stage;
      onStage?.({ stage: title });
    }
    const heading = el('h1', title);
    heading.tabIndex = -1;
    const header = el('div', '', 'page-heading');
    header.append(heading);
    root.append(header);
    if (stage !== postDeploymentStage) root.append(architectureSummary());
    rail.hidden = false;
    renderRail(done);
    renderActions(done);
    if (stage === choiceStage) {
      workflowChoice();
      if (focus) heading.focus();
      return;
    }
    const panel = el('div', '', 'panel workflow-panel');
    if (stage === postDeploymentStage && validation) {
      root.append(panel);
      postDeployment(panel, heading);
      if (focus) heading.focus();
      return;
    }
    const requirements = el('section', '', 'step-requirements');
    requirements.id = 'required-steps';
    requirements.tabIndex = -1;
    requirements.setAttribute('aria-labelledby', 'required-steps-title');
    const message = el('p', notice, 'status');
    message.hidden = !notice;
    message.setAttribute('role', 'status');
    message.dataset.state = failed ? 'failed' : '';
    panel.append(requirements);
    renderStage[stage]?.(panel, requirements, message);
    updateRequirements(requirements);
    panel.addEventListener('input', () => { if (showRequirements) updateRequirements(requirements); });
    if (!message.parentElement) panel.append(message);
    if (busy) for (const element of panel.querySelectorAll('input, select, button')) element.disabled = true;
    root.append(panel);
    if (focus) heading.focus();
  }

  function openView(index) {
    active = true;
    root.hidden = false;
    actions.hidden = false;
    showStage(index);
  }

  function start() {
    room = defaultRoom();
    switchPreparationChecked = 0;
    readiness = defaultReadiness(count());
    openView(architectureStage);
  }

  return { start, end, ...(simulation && { preview }), active: () => active };
}
