import ciscoLogo from './assets/cisco-logo.png';
import bookingNavigatorImage from './assets/cisco-room-navigator-wall.png';
import teamsLogo from './assets/microsoft-teams.svg';
import zoomLogo from './assets/zoom-logo.png';
import diagram2WEQ8P from './assets/wire-diagrams/2W-EQ-8P.png';
import diagram2WEQ12P from './assets/wire-diagrams/2W-EQ-12P.png';
import diagram2WEQ24P from './assets/wire-diagrams/2W-EQ-24P.png';
import diagram2WG28P from './assets/wire-diagrams/2W-G2-8P.png';
import diagram2WG212P from './assets/wire-diagrams/2W-G2-12P.png';
import diagram2WG224P from './assets/wire-diagrams/2W-G2-24P.png';
import diagram3WEQ12P from './assets/wire-diagrams/3W-EQ-12P.png';
import diagram3WEQ24P from './assets/wire-diagrams/3W-EQ-24P.png';
import diagram3WG212P from './assets/wire-diagrams/3W-G2-12P.png';
import diagram3WG224P from './assets/wire-diagrams/3W-G2-24P.png';
import fullDiagram2WEQ8P from './assets/wire-diagrams/fullres/2W-EQ-8P.webp';
import fullDiagram2WEQ12P from './assets/wire-diagrams/fullres/2W-EQ-12P.webp';
import fullDiagram2WEQ24P from './assets/wire-diagrams/fullres/2W-EQ-24P.webp';
import fullDiagram2WG28P from './assets/wire-diagrams/fullres/2W-G2-8P.webp';
import fullDiagram2WG212P from './assets/wire-diagrams/fullres/2W-G2-12P.webp';
import fullDiagram2WG224P from './assets/wire-diagrams/fullres/2W-G2-24P.webp';
import fullDiagram3WEQ12P from './assets/wire-diagrams/fullres/3W-EQ-12P.webp';
import fullDiagram3WEQ24P from './assets/wire-diagrams/fullres/3W-EQ-24P.webp';
import fullDiagram3WG212P from './assets/wire-diagrams/fullres/3W-G2-12P.webp';
import fullDiagram3WG224P from './assets/wire-diagrams/fullres/3W-G2-24P.webp';
import { checkMacroCapacity } from './capacity.js';
import { inspectCatalyst, persistCatalyst } from './catalyst.js';
import { applyCodecCorrections, codecReady, inspectCodec } from './codec-validation.js';
import { codecModel, normalizeHost, normalizeSerial, openCodecSession, supportedCodecModels } from './device.js';
import { deployRoom } from './deploy.js';
import { observeRoomState, roomStateScenarios } from './deployment-evidence.js';
import { roomPlan } from './plan.js';
import { installationGuide, prerequisites, supportedSwitches } from './prerequisites.js';
import { fetchCatalog, verifyRelease } from './releases.js';
import { inspectAccounts, provisionAccounts } from './webex/accounts.js';
import { createWebexApi, sameWebexTarget } from './webex/api.js';
import { createWebexSession } from './webex/oauth.js';
import { blueprintTags, blueprintVersionTag } from './webex/tags.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const homeStage = -2;
const choiceStage = -1;
const architectureStage = 0;
const readinessStage = 1;
const webexSignInStage = 2;
const accountCheckStage = 3;
const localSignInStage = 4;
const validationStage = 5;
const switchConfigurationStage = 6;
const deploymentIndex = 7;
const sharedStages = [localSignInStage, validationStage, switchConfigurationStage, deploymentIndex];
const stageNames = [
  'Room Architecture', 'Installation Readiness', 'Webex Sign-In', 'Local administrator accounts', 'Local Sign-In',
  'Codec Validation', 'Switch Configuration', 'Deployment and Verification',
];
const repository = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint';
const wiringDiagramImages = {
  '2W-EQ-8P.pdf': diagram2WEQ8P,
  '2W-EQ-12P.pdf': diagram2WEQ12P,
  '2W-EQ-24P.pdf': diagram2WEQ24P,
  '2W-G2-8P.pdf': diagram2WG28P,
  '2W-G2-12P.pdf': diagram2WG212P,
  '2W-G2-24P.pdf': diagram2WG224P,
  '3W-EQ-12P.pdf': diagram3WEQ12P,
  '3W-EQ-24P.pdf': diagram3WEQ24P,
  '3W-G2-12P.pdf': diagram3WG212P,
  '3W-G2-24P.pdf': diagram3WG224P,
};
const fullWiringDiagramImages = {
  '2W-EQ-8P.pdf': fullDiagram2WEQ8P,
  '2W-EQ-12P.pdf': fullDiagram2WEQ12P,
  '2W-EQ-24P.pdf': fullDiagram2WEQ24P,
  '2W-G2-8P.pdf': fullDiagram2WG28P,
  '2W-G2-12P.pdf': fullDiagram2WG212P,
  '2W-G2-24P.pdf': fullDiagram2WG224P,
  '3W-EQ-12P.pdf': fullDiagram3WEQ12P,
  '3W-EQ-24P.pdf': fullDiagram3WEQ24P,
  '3W-G2-12P.pdf': fullDiagram3WG212P,
  '3W-G2-24P.pdf': fullDiagram3WG224P,
};
const softwareExperiences = {
  cisco: { name: 'Cisco Rooms', logo: ciscoLogo },
  mtr: { name: 'Microsoft Teams Rooms', logo: teamsLogo },
  zoom: { name: 'Zoom Rooms', logo: zoomLogo },
};
const defaultRoom = () => ({
  topology: 'two-way', switchModel: '', experience: 'cisco', schedulerPanels: false, registration: '',
});
const defaultReadiness = (roomCount = 2) => ({
  codecModels: Array.from({ length: roomCount }, () => 'Codec Pro G2'),
  wiring: false,
  placement: false,
  displays: false,
  usb: false,
  switch: false,
});
const role = (i) => i ? 'Node ' + i : 'Primary Codec';
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function markRequired(caption) {
  const marker = el('span', ' *', 'required-marker');
  marker.setAttribute('aria-hidden', 'true');
  caption.append(marker);
}

function label(text, field, { required = false } = {}) {
  const node = el('label');
  const caption = el('span', text);
  if (required) {
    field.required = true;
    markRequired(caption);
  }
  node.append(caption, field);
  return node;
}

function select(options, value) {
  const node = el('select');
  for (const option of options) {
    const [id, text, disabled] = Array.isArray(option) ? option : [option, option, false];
    const item = new Option(text, id);
    item.disabled = Boolean(disabled);
    node.append(item);
  }
  node.value = value;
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
  const firstPort = (138 - (columns * 10 - 2)) / 2;
  for (const y of [10, 24]) {
    for (let port = 0; port < columns; port += 1) {
      const x = firstPort + port * 10;
      diagram.append(svgNode('path', { class: 'switch-port', d: 'M' + x + ' ' + y + 'h8v5h-1.5v2h-5v-2h-1.5z' }));
    }
  }
  return diagram;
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
  const legend = el('legend', title);
  markRequired(legend);
  group.append(legend);
  if (description) group.append(el('p', description, 'architecture-group-description'));
  group.append(choices);
  for (const { value, name: optionName, badge, description, footnote, visual, disabled = false } of options) {
    const radio = input('radio', value);
    radio.name = name;
    radio.id = name + '-' + value;
    radio.checked = selected === value;
    radio.disabled = disabled;
    radio.required = !disabled;
    radio.className = 'sr-only';
    if (onChange) radio.addEventListener('change', () => { if (radio.checked) onChange(value); });
    const option = el('label', '', 'architecture-option');
    const content = el('span', '', 'architecture-option-content');
    const optionTitle = el('span', optionName, 'architecture-option-title');
    optionTitle.id = radio.id + '-title';
    if (badge) optionTitle.append(el('span', ' ' + badge, 'architecture-option-badge'));
    radio.setAttribute('aria-labelledby', optionTitle.id);
    content.append(optionTitle);
    const detailIds = [];
    for (const [kind, text] of [['description', description], ['footnote', footnote]]) {
      if (!text) continue;
      const detail = el('span', text, 'architecture-option-' + kind);
      detail.id = radio.id + '-' + kind;
      content.append(detail);
      detailIds.push(detail.id);
    }
    if (detailIds.length) radio.setAttribute('aria-describedby', detailIds.join(' '));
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

function list(items) {
  const node = el('ul', '', 'discovery-list');
  node.append(...items.map((item) => el('li', item)));
  return node;
}

const newAccountUsername = 'dws_admin';
const minimumPasswordLength = 8;
const maximumPasswordLength = 255;
const passwordCharacterSets = [
  'abcdefghijkmnopqrstuvwxyz',
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  '23456789',
  '!@#$%^&*()-_=+[]{}?',
];

function randomPassword(length, characterSets) {
  const alphabet = characterSets.join('');
  const value = new Uint32Array(1);
  const randomIndex = (max) => {
    const range = 0x1_0000_0000;
    const ceiling = range - (range % max);
    do { crypto.getRandomValues(value); } while (value[0] >= ceiling);
    return value[0] % max;
  };
  const password = characterSets.map((characters) => characters[randomIndex(characters.length)]);
  while (password.length < length) password.push(alphabet[randomIndex(alphabet.length)]);
  for (let index = password.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(index + 1);
    [password[index], password[swap]] = [password[swap], password[index]];
  }
  return password.join('');
}

function showPasswordGenerator(container, password) {
  const dialog = el('dialog', '', 'workflow-dialog password-generator-dialog');
  dialog.setAttribute('aria-label', 'Generate password');
  const form = el('form');
  form.method = 'dialog';
  const style = select([
    ['4', 'Letters, numbers and symbols'],
    ['3', 'Letters and numbers'],
    ['2', 'Letters only'],
  ], '4');
  style.autofocus = true;
  const length = input('number', '20');
  length.min = minimumPasswordLength;
  length.max = maximumPasswordLength;
  length.step = 1;
  const settings = el('div', '', 'configuration-fields');
  settings.append(label('Style', style), label('Length (characters)', length, { required: true }));

  const preview = input('text');
  preview.readOnly = true;
  const regenerate = el('button', 'Regenerate');
  regenerate.type = 'button';
  const cancel = el('button', 'Cancel');
  cancel.type = 'button';
  const apply = el('button', 'Use password', 'primary');
  apply.type = 'submit';
  const actions = el('div', '', 'page-actions');
  actions.append(cancel, apply);
  form.append(el('h2', 'Generate password'), settings,
    el('p', 'Choose a style that meets your Codec’s password policy.', 'field-note'),
    label('Generated password', preview), regenerate, actions);
  dialog.append(form);

  function regeneratePassword() {
    const valid = length.validity.valid;
    preview.value = valid ? randomPassword(length.valueAsNumber, passwordCharacterSets.slice(0, Number(style.value))) : '';
    regenerate.disabled = apply.disabled = !valid;
  }

  length.addEventListener('input', regeneratePassword);
  style.addEventListener('change', regeneratePassword);
  regenerate.addEventListener('click', regeneratePassword);
  cancel.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!preview.value) return;
    password.value = preview.value;
    dialog.close();
    password.dispatchEvent(new Event('input', { bubbles: true }));
    password.focus({ preventScroll: true });
  });
  dialog.addEventListener('close', () => {
    preview.value = '';
    dialog.remove();
  }, { once: true });
  regeneratePassword();
  container.append(dialog);
  dialog.showModal();
}

function passwordControl({ newAccount = false } = {}) {
  const password = input('password');
  password.autocomplete = newAccount ? 'new-password' : 'current-password';
  password.maxLength = maximumPasswordLength;
  if (newAccount) password.minLength = minimumPasswordLength;
  const control = el('div', '', 'password-control');
  const field = el('div', '', 'password-control-field');
  field.append(label('Password', password, { required: true }));
  const reveal = el('button', '', 'password-reveal');
  reveal.type = 'button';
  reveal.setAttribute('aria-label', 'Show password');
  reveal.setAttribute('aria-pressed', 'false');
  reveal.title = 'Show password';
  const eye = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  eye.append(svgNode('path', { d: 'M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6z' }),
    svgNode('circle', { cx: 12, cy: 12, r: 2.7 }));
  reveal.append(eye);
  reveal.addEventListener('click', () => {
    const visible = password.type === 'password';
    password.type = visible ? 'text' : 'password';
    reveal.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    reveal.setAttribute('aria-pressed', String(visible));
    reveal.title = visible ? 'Hide password' : 'Show password';
    password.focus({ preventScroll: true });
  });
  field.append(reveal);
  control.append(field);
  if (newAccount) {
    const generateButton = el('button', '', 'password-generate');
    generateButton.type = 'button';
    generateButton.title = 'Generate password';
    generateButton.setAttribute('aria-label', 'Generate password');
    generateButton.setAttribute('aria-haspopup', 'dialog');
    const die = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    die.append(svgNode('rect', { x: 4, y: 4, width: 16, height: 16, rx: 3 }));
    for (const [cx, cy] of [[8, 8], [16, 8], [12, 12], [8, 16], [16, 16]]) {
      die.append(svgNode('circle', { cx, cy, r: 1 }));
    }
    generateButton.append(die);
    generateButton.addEventListener('click', () => showPasswordGenerator(control, password));
    control.append(generateButton);
  }
  return { control, password };
}

function credentialFields(container, labelText) {
  const group = el('fieldset', '', 'codec-settings');
  group.append(el('legend', labelText));
  container.append(group);
  return credentialInputs(group);
}

function credentialInputs(container, { username: defaultUsername = '', password: defaultPassword = '', newAccount = false } = {}) {
  const username = input('text', defaultUsername);
  username.maxLength = 127;
  username.autocomplete = 'username';
  if (newAccount) username.placeholder = newAccountUsername + ' recommended';
  const { control, password } = passwordControl({ newAccount });
  password.value = defaultPassword;
  const fields = el('div', '', 'configuration-fields');
  fields.append(label('Username', username, { required: true }), control);
  container.append(fields);
  return () => {
    const result = { username: username.value.trim(), password: password.value };
    if (!newAccount) password.value = '';
    if (newAccount && result.password.length < minimumPasswordLength) {
      throw new Error('Use a password with at least ' + minimumPasswordLength + ' characters.');
    }
    return result;
  };
}

function commonCredentialCard(container, title, options) {
  const card = el('section', '', 'local-account-card common-credential-card');
  const heading = el('h3', title);
  heading.id = 'common-credential-heading';
  card.setAttribute('aria-labelledby', heading.id);
  card.append(heading);
  container.append(card);
  return credentialInputs(card, options);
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
  const details = [device?.product, device?.host, device?.serial].filter(Boolean);
  card.append(header);
  if (details.length) card.append(el('p', details.join(' · '), 'local-account-device-meta'));
  return card;
}

export function mountWorkflow({ root, rail, actions, catalogUrl, connect, pagesPreview, onExit }) {
  let active = false;
  let stage = architectureStage;
  let mode;
  let busy;
  let notice = '';
  let failed = false;
  let catalog;
  let catalogLoad;
  let release;
  let releaseTag = '';
  let room = defaultRoom();
  let readiness = defaultReadiness();
  let inventory;
  let webexProfile;
  let signingInToWebex = false;
  let localDraft = [];
  let localScope = [];
  let query = '';
  let assignments = [];
  let webexDevicesReady = false;
  let showRequirements = false;
  let accounts;
  let accountMode = 'common';
  let cloudAccountChoice = 'add-common';
  let signInCredentials;
  let accountSelectionConfirmed = false;
  let usernames = [];
  let accountMessages = [];
  let sessions = [];
  let simulation;
  let signInResults = [];
  let modelChoices = [];
  let validations;
  let switchResult;
  let switchSaved;
  let usbPrepared = false;
  let usbInstalled = false;
  let switchCredentials;
  let review;
  let progress = [];
  let installed = false;
  let testStep = -1;
  let results = [];

  const useLocalWebex = import.meta.env.BLUEPRINT_LOCAL_WEBEX && location.origin === 'http://localhost:5180';
  const webex = createWebexSession(import.meta.env.VITE_WEBEX_CLIENT_ID, (reason) => {
    if (!active || mode !== 'cloud') return;
    const testWasRunning = stage === deploymentIndex && testStep >= 0 && testStep < roomStateScenarios(count() === 3).length;
    busy?.abort();
    busy = undefined;
    if (stage === deploymentIndex && deploymentVerified()) {
      clearWebexProfile();
      notice = reason + ' Deployment is verified. Finish without applying DWS tags.';
      failed = true;
      render();
      return;
    }
    clearScope();
    clearWebexProfile();
    inventory = undefined;
    if (stage > webexSignInStage) stage = webexSignInStage;
    notice = reason + (testWasRunning ? ' Use the Primary Room Navigator to return the room to Split.' : '');
    failed = true;
    render();
  });
  const api = createWebexApi(webex, { local: useLocalWebex });
  const count = () => room.topology === 'three-way' ? 3 : 2;
  const cloudScope = () => assignments.map((id) => inventory?.devices.find((device) => device.id === id));
  const scope = () => mode === 'cloud' ? cloudScope() : localScope;
  const route = () => [
    homeStage, architectureStage, readinessStage, choiceStage,
    ...(mode === 'cloud' ? [webexSignInStage, accountCheckStage] : []),
    ...sharedStages,
  ];
  const devices = () => scope().map((device, i) => ({ ...device, model: modelChoices[i] }));
  const canWrite = () => Boolean(simulation) || (!pagesPreview && catalog?.fixture === false);
  const canTagDwsDevices = () => !simulation && mode === 'cloud' && canWrite() && Boolean(webex.accessToken());
  const deploymentVerified = () => installed &&
    testStep >= roomStateScenarios(count() === 3).length && results.every(({ good }) => good);
  const completeScope = () => {
    const selected = cloudScope();
    return selected.length === count() && selected.every((device) => device?.selectable) &&
      ['id', 'serial', 'host'].every((key) => new Set(selected.map((device) => device[key])).size === count());
  };

  function clearReview() {
    review = undefined;
    installed = false;
    progress = [];
    testStep = -1;
    results = [];
  }

  function clearSwitch() {
    switchResult = undefined;
    switchSaved = undefined;
    switchCredentials = undefined;
    usbPrepared = false;
    usbInstalled = false;
    clearReview();
  }

  function clearCodecValidation() {
    modelChoices = [...readiness.codecModels];
    validations = undefined;
    clearSwitch();
  }

  function disconnect() {
    sessions.forEach((session) => session?.close());
    sessions = [];
    localScope = [];
    signInResults = [];
    clearCodecValidation();
  }

  function resetEvidence() {
    accounts = undefined;
    cloudAccountChoice = 'add-common';
    signInCredentials = undefined;
    accountSelectionConfirmed = false;
    accountMessages = [];
    usernames = [];
    accountMode = 'common';
    disconnect();
  }

  function clearScope() {
    assignments = [];
    webexDevicesReady = false;
    localScope = [];
    localDraft = [];
    resetEvidence();
  }

  function clearWebexProfile() {
    webexProfile?.controller.abort();
    webexProfile = undefined;
  }

  function resetRoute({ keepWebex = false, keepSimulation = false } = {}) {
    if (keepWebex) webex.cancelSignIn();
    else webex.clear();
    clearScope();
    clearWebexProfile();
    inventory = undefined;
    query = '';
    showRequirements = false;
    mode = undefined;
    notice = '';
    failed = false;
    if (!keepSimulation) simulation = undefined;
  }

  function end({ keepWebex = false } = {}) {
    active = false;
    busy?.abort();
    busy = undefined;
    resetRoute({ keepWebex });
    stage = architectureStage;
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

  async function run(text, operation) {
    if (busy || !active) return;
    const controller = new AbortController();
    busy = controller;
    failed = false;
    notice = text;
    render(false);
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

  function canVisit(index, done) {
    const path = route();
    const position = path.indexOf(index);
    return position >= 0 && path.slice(1, position).every((step) =>
      step === choiceStage ? Boolean(mode) : done[step]);
  }

  function showStage(index) {
    notice = '';
    failed = false;
    showRequirements = false;
    stage = index;
    window.scrollTo(0, 0);
    render(true);
  }

  function nextStage() {
    const path = route();
    return path[path.indexOf(stage) + 1];
  }

  function advance() {
    if (busy || !active) return;
    const next = nextStage();
    if (next === undefined) return;
    if (canVisit(next, completion())) {
      showStage(next);
    } else {
      showRequirements = true;
      const summary = root.querySelector('#required-steps');
      if (summary) {
        updateRequirements(summary);
        summary.focus();
      }
    }
  }

  function restartInstallation() {
    if (stage === deploymentIndex && testStep >= 0 && testStep < roomStateScenarios(count() === 3).length) {
      notice = 'Return the room to Split and verify the state before restarting.';
      failed = true;
      render();
      return;
    }
    confirmAction('Start over?', [
      'You’ll return to Home. Your room choices, device selections, and verification progress will be cleared.',
      'The installer will close any Codec connections and clear sign-in information from this session.',
      'Changes already applied to Codecs or the Catalyst switch will stay in place.',
    ], () => {
      release = undefined;
      releaseTag = catalog?.releases[0]?.tag ?? '';
      end();
      onExit();
    }, { cancelLabel: 'Keep going', confirmLabel: 'Start over', danger: true });
  }

  function completion() {
    const cloud = mode === 'cloud';
    return [
      Boolean(release && room.switchModel),
      Boolean(readiness.wiring && readiness.placement && readiness.displays && readiness.usb && readiness.switch &&
        readiness.codecModels.length === count() && readiness.codecModels.every((model) => supportedCodecModels.includes(model))),
      cloud && Boolean(webex.accessToken() && webexDevicesReady && completeScope()),
      cloud && accountSelectionConfirmed,
      Boolean(sessions.length === count() && sessions.every(Boolean)),
      Boolean(validations?.length === count() && validations.every(codecReady)),
      Boolean(switchSaved),
      deploymentVerified(),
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
    cancelLabel = 'Cancel', confirmLabel = 'Confirm', danger = false, choices, content,
  } = {}) {
    const dialog = el('dialog', '', 'workflow-dialog');
    const form = el('form');
    form.method = 'dialog';
    const heading = el('h2', title);
    const actions = el('div', '', choices?.length > 1 ? 'dialog-role-choices' : 'page-actions');
    const cancel = ['cancel', cancelLabel, false];
    const options = choices ? [...choices, cancel] : [cancel, ['confirm', confirmLabel]];
    for (const [value, text, primary = true, detail] of options) {
      const control = el('button', text, primary ? (danger ? 'restart-confirm' : 'primary') : '');
      if (detail) {
        control.classList.add('replacement-option');
        control.replaceChildren(el('span', text), el('strong', detail));
      }
      control.value = value;
      control.autofocus = value === 'cancel';
      actions.append(control);
    }
    const description = content ?? list(lines);
    description.id = 'workflow-dialog-description';
    form.append(heading, description, actions);
    dialog.setAttribute('aria-label', title);
    dialog.setAttribute('aria-describedby', description.id);
    dialog.append(form);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (active && dialog.returnValue && dialog.returnValue !== 'cancel') action(dialog.returnValue);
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

  function architectureSummary() {
    const summary = el('section', '', 'workflow-architecture-summary');
    const heading = el('h2', 'Selected Room Architecture');
    heading.id = 'workflow-architecture-summary-title';
    summary.setAttribute('aria-labelledby', heading.id);
    const details = el('dl');
    for (const [title, value] of [
      ['Blueprint version', releaseTag || 'Pending'],
      ['Number of rooms', count() === 3 ? 'Three rooms' : 'Two rooms'],
      ['Software Experience', softwareExperiences[room.experience].name],
      ['Booking Navigator', room.schedulerPanels ? 'Included' : 'Not included'],
      ['Catalyst switch', room.switchModel || 'Pending'],
    ]) {
      const field = el('div');
      field.append(el('dt', title), el('dd', value));
      details.append(field);
    }
    summary.append(heading, details);
    return summary;
  }

  function architecture(panel) {
    const releases = (catalog?.releases ?? []).map(({ tag }, index) => ({
      value: tag, name: tag, badge: index === 0 ? 'Latest' : '',
    }));
    panel.classList.add('workflow-architecture');
    if (!catalog && busy) {
      const loading = el('div', '', 'release-catalog-loading');
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-live', 'polite');
      loading.setAttribute('aria-atomic', 'true');
      const spinner = el('span', '', 'release-catalog-spinner');
      spinner.setAttribute('aria-hidden', 'true');
      loading.append(spinner, el('span', 'Fetching Blueprint releases from GitHub…'));
      panel.append(loading);
    } else {
      const releaseGroup = optionGroup('Blueprint version', 'blueprint-version', releases, releaseTag, {
        onChange: async (tag) => {
          clearScope();
          releaseTag = tag;
          release = undefined;
          await verifyArchitectureRelease();
          if (active && stage === architectureStage && releaseTag === tag) {
            document.getElementById('blueprint-version-' + tag)?.focus({ preventScroll: true });
          }
        },
      });
      panel.append(releaseGroup);
    }
    const releaseActions = el('div', '', 'architecture-release-actions');
    releaseActions.append(button('Explore older releases', () => {
      window.open('https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/releases', '_blank', 'noopener,noreferrer');
    }));
    if (release) releaseActions.append(el('p', 'Release ' + release.tag + ' assets verified.', 'architecture-release-status'));
    if (!catalog && !busy) releaseActions.append(button('Load release catalog', loadCatalog));
    else if (releaseTag && !release && !busy) releaseActions.append(button('Retry release verification', verifyArchitectureRelease));
    panel.append(releaseActions);

    panel.append(optionGroup('Number of rooms', 'room-count', [
      { value: 'two-way', name: 'Two rooms', visual: roomDiagram(2) },
      { value: 'three-way', name: 'Three rooms', visual: roomDiagram(3) },
    ], room.topology, {
      grid: true,
      onChange: (topology) => {
        room.topology = topology;
        readiness = defaultReadiness(topology === 'three-way' ? 3 : 2);
        if (!supportedSwitches(topology).some(([model]) => model === room.switchModel)) room.switchModel = '';
        clearScope();
        render();
        document.getElementById('room-count-' + topology)?.focus({ preventScroll: true });
      },
    }));
    panel.append(el('p', 'Device Scope: one Primary Codec and ' + (count() === 3 ? 'two Node Codecs.' : 'one Node Codec.'), 'architecture-scope'));

    const experienceGroup = optionGroup('Software Experience', 'software-experience', [
      {
        value: 'cisco', name: softwareExperiences.cisco.name, visual: platformLogo(softwareExperiences.cisco.logo),
        description: 'Cisco’s native meeting and room controls on RoomOS.',
        footnote: 'Webex, SIP, and Native Zoom Cross Launch available.',
      },
      {
        value: 'mtr', name: softwareExperiences.mtr.name, badge: 'Future', visual: platformLogo(softwareExperiences.mtr.logo),
        description: 'MTR on Cisco RoomOS.', disabled: true,
      },
      {
        value: 'zoom', name: softwareExperiences.zoom.name, badge: 'Not Planned', visual: platformLogo(softwareExperiences.zoom.logo),
        description: 'Zoom Rooms as the primary room experience on Cisco RoomOS.', disabled: true,
      },
    ], room.experience, {
      grid: true,
      onChange: (experience) => {
        room.experience = experience;
        inventory = undefined;
        query = '';
        clearScope();
        render();
        document.getElementById('software-experience-' + experience)?.focus({ preventScroll: true });
      },
    });
    experienceGroup.classList.add('architecture-experience-group');
    panel.append(experienceGroup);

    const booking = el('label', '', 'architecture-option architecture-booking');
    const imageFrame = el('span', '', 'architecture-booking-image');
    const image = el('img');
    image.src = bookingNavigatorImage;
    image.alt = '';
    imageFrame.append(image);
    const bookingDetails = el('span', '', 'architecture-option-content');
    const bookingTitle = el('span', 'Booking Navigator', 'architecture-option-title');
    bookingTitle.id = 'booking-navigator-title';
    const bookingDescription = el('span', 'Include a wall-mounted Cisco Room Navigator for room bookings.', 'architecture-option-description');
    bookingDescription.id = 'booking-navigator-description';
    bookingDetails.append(bookingTitle, bookingDescription);
    const scheduler = input('checkbox');
    scheduler.id = 'booking-navigator';
    scheduler.checked = room.schedulerPanels;
    scheduler.setAttribute('aria-labelledby', bookingTitle.id);
    scheduler.setAttribute('aria-describedby', bookingDescription.id);
    scheduler.addEventListener('change', () => {
      room.schedulerPanels = scheduler.checked;
      readiness.wiring = false;
      clearScope();
      render();
      document.getElementById(scheduler.id)?.focus({ preventScroll: true });
    });
    booking.append(imageFrame, bookingDetails, scheduler);
    panel.append(booking);

    const switchOptions = supportedSwitches(room.topology).map(([model]) => {
      const ports = Number(model.match(/-(\d+)P$/)[1]);
      return { value: model, name: model, description: ports + ' ports', visual: switchDiagram(ports) };
    });
    const switchGroup = optionGroup('Catalyst switch', 'catalyst-switch', switchOptions, room.switchModel, {
      grid: true,
      onChange: (model) => {
        room.switchModel = model;
        readiness = { ...readiness, wiring: false, placement: false, displays: false, usb: false, switch: false };
        clearScope();
        render();
        document.getElementById('catalyst-switch-' + model)?.focus({ preventScroll: true });
      },
    });
    switchGroup.classList.add('architecture-switch-group');
    panel.append(switchGroup);
  }

  function readinessStageView(panel) {
    panel.classList.add('readiness-panel');
    panel.append(
      el('p', 'Confirm the physical installation is complete and ready for device preparation.', 'readiness-intro'),
      el('h2', 'Review the room wiring'),
      el('p', 'Choose the installed Codec model in each room to show the available wiring references for this room count and Catalyst switch.'),
    );

    const modelOptions = [['', 'Select the installed Codec model'], ...supportedCodecModels.map((model) => [model, model])];
    const modelFields = el('div', '', 'readiness-codec-models');
    for (let index = 0; index < count(); index += 1) {
      readiness.codecModels[index] ??= 'Codec Pro G2';
      modelChoices[index] ??= readiness.codecModels[index];
      const model = select(modelOptions, readiness.codecModels[index]);
      model.id = 'readiness-codec-model-' + index;
      model.required = true;
      model.addEventListener('change', () => {
        readiness.codecModels[index] = model.value;
        readiness.wiring = false;
        modelChoices[index] = model.value;
        render();
        document.getElementById(model.id)?.focus({ preventScroll: true });
      });
      modelFields.append(label(role(index) + ' model', model, { required: true }));
    }
    panel.append(modelFields);

    const viewer = el('dialog', '', 'readiness-diagram-viewer');
    viewer.setAttribute('aria-labelledby', 'readiness-diagram-viewer-title');
    const viewerLayout = el('div', '', 'readiness-diagram-viewer-layout');
    const viewerToolbar = el('div', '', 'readiness-diagram-viewer-toolbar');
    const viewerTitle = el('h2', 'Wiring diagram', 'readiness-diagram-viewer-title');
    viewerTitle.id = 'readiness-diagram-viewer-title';
    const viewerHeading = el('div');
    viewerHeading.append(viewerTitle, el('p', 'Scroll to zoom at the pointer · drag in any direction to pan', 'readiness-diagram-viewer-hint'));
    const viewerControls = el('div', '', 'readiness-diagram-viewer-controls');
    const zoomOut = button('−', () => setZoom(scale / 1.25));
    zoomOut.setAttribute('aria-label', 'Zoom out');
    const zoomIn = button('+', () => setZoom(scale * 1.25));
    zoomIn.setAttribute('aria-label', 'Zoom in');
    const zoomReset = button('Fit', () => setZoom(1));
    zoomReset.setAttribute('aria-label', 'Fit diagram to viewport');
    const zoomStatus = el('span', '100%', 'readiness-diagram-zoom-status');
    zoomStatus.setAttribute('aria-live', 'polite');
    const closeViewer = button('Close', () => viewer.close());
    closeViewer.autofocus = true;
    viewerControls.append(zoomOut, zoomStatus, zoomIn, zoomReset, closeViewer);
    viewerToolbar.append(viewerHeading, viewerControls);
    const viewport = el('div', '', 'readiness-diagram-viewport');
    viewport.setAttribute('aria-label', 'Zoomable wiring diagram. Scroll over a detail to zoom toward it, then drag in any direction to inspect the drawing.');
    const viewerImage = el('img', '', 'readiness-diagram-full-image');
    viewerImage.draggable = false;
    viewport.append(viewerImage);
    viewerLayout.append(viewerToolbar, viewport);
    viewer.append(viewerLayout);

    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;
    let dragStart;
    let zoomAnchor;
    const fitViewerImage = () => {
      if (!viewerImage.naturalWidth || !viewerImage.naturalHeight) return;
      const fitScale = Math.min(
        viewport.clientWidth / viewerImage.naturalWidth,
        viewport.clientHeight / viewerImage.naturalHeight,
      );
      viewerImage.style.width = viewerImage.naturalWidth * fitScale + 'px';
      viewerImage.style.height = viewerImage.naturalHeight * fitScale + 'px';
    };
    const panBounds = () => ({
      maxX: Math.abs(viewerImage.offsetWidth * scale - viewport.clientWidth) / 2,
      maxY: Math.abs(viewerImage.offsetHeight * scale - viewport.clientHeight) / 2,
    });
    const clampOffset = () => {
      const { maxX, maxY } = panBounds();
      offsetX = Math.max(-maxX, Math.min(maxX, offsetX));
      offsetY = Math.max(-maxY, Math.min(maxY, offsetY));
    };
    const updateViewer = () => {
      fitViewerImage();
      clampOffset();
      viewerImage.style.transform = 'translate(' + offsetX + 'px, ' + offsetY + 'px) scale(' + scale + ')';
      zoomStatus.textContent = Math.round(scale * 100) + '%';
      const { maxX, maxY } = panBounds();
      viewport.classList.toggle('is-pannable', maxX > 0 || maxY > 0);
      zoomOut.disabled = scale <= 1;
      zoomIn.disabled = scale >= 5;
      zoomReset.disabled = scale === 1 && offsetX === 0 && offsetY === 0;
    };
    const resizeObserver = new ResizeObserver(updateViewer);
    viewer.addEventListener('close', () => resizeObserver.disconnect());
    function setZoom(nextScale, point = zoomAnchor) {
      const next = Math.max(1, Math.min(5, nextScale));
      if (next === scale) return;
      const focalX = (point?.x ?? viewport.clientWidth / 2) - viewport.clientWidth / 2;
      const focalY = (point?.y ?? viewport.clientHeight / 2) - viewport.clientHeight / 2;
      const ratio = next / scale;
      offsetX = focalX - (focalX - offsetX) * ratio;
      offsetY = focalY - (focalY - offsetY) * ratio;
      scale = next;
      if (scale === 1) offsetX = offsetY = 0;
      updateViewer();
    }
    const openViewer = (src, title, alt) => {
      viewerTitle.textContent = title;
      viewerImage.src = src;
      viewerImage.alt = alt;
      scale = 1;
      offsetX = offsetY = 0;
      zoomAnchor = undefined;
      viewer.showModal();
      resizeObserver.observe(viewport);
      updateViewer();
    };
    viewerImage.addEventListener('load', updateViewer);
    viewport.addEventListener('wheel', (event) => {
      event.preventDefault();
      const bounds = viewport.getBoundingClientRect();
      zoomAnchor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      setZoom(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), zoomAnchor);
    }, { passive: false });
    viewport.addEventListener('pointerdown', (event) => {
      const { maxX, maxY } = panBounds();
      if (event.button !== 0 || (maxX <= 0 && maxY <= 0)) return;
      dragStart = { x: event.clientX, y: event.clientY, offsetX, offsetY };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('is-panning');
      event.preventDefault();
    });
    viewport.addEventListener('pointermove', (event) => {
      if (!dragStart) {
        const bounds = viewport.getBoundingClientRect();
        zoomAnchor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
        return;
      }
      offsetX = dragStart.offsetX + event.clientX - dragStart.x;
      offsetY = dragStart.offsetY + event.clientY - dragStart.y;
      updateViewer();
    });
    const stopDragging = () => {
      dragStart = undefined;
      viewport.classList.remove('is-panning');
    };
    viewport.addEventListener('pointerup', stopDragging);
    viewport.addEventListener('pointercancel', stopDragging);
    viewport.addEventListener('lostpointercapture', stopDragging);
    viewer.addEventListener('click', (event) => {
      if (event.target === viewer) viewer.close();
    });
    viewer.addEventListener('keydown', (event) => {
      if (event.key === '+' || event.key === '=') setZoom(scale * 1.25);
      else if (event.key === '-') setZoom(scale / 1.25);
      else if (event.key === '0') setZoom(1);
    });

    const modelsSelected = readiness.codecModels.length === count() && readiness.codecModels.every(Boolean);
    if (modelsSelected && room.switchModel) {
      const portCount = room.switchModel.match(/-(\d+)P$/)?.[1];
      const prefix = room.topology === 'three-way' ? '3W' : '2W';
      const reference = release?.prerequisiteRef || 'main';
      const selectedModel = readiness.codecModels[0];
      if (new Set(readiness.codecModels).size > 1) {
        panel.append(el('p', 'The repository does not publish a combined diagram for mixed Codec models. This drawing follows the Primary Codec model; use the approved room design to confirm the complete mixed-model cabling.', 'readiness-mixed-note'));
      }
      const rooms = [role(0)];
      const suffix = selectedModel === 'Codec EQ' ? 'EQ' : (selectedModel === 'Codec Pro G2' ? 'G2' : '');
      const diagramName = suffix && portCount ? prefix + '-' + suffix + '-' + portCount + 'P.pdf' : '';
      const diagramUrl = diagramName
        ? 'https://raw.githubusercontent.com/DevicesCoe/DivisibleWorkspaceBlueprint/' + reference + '/wire-diagrams/' + diagramName
        : '';
      const diagram = el('section', '', 'readiness-diagram');
      diagram.setAttribute('aria-label', 'Wiring reference for ' + rooms.join(' and '));
      if (diagramUrl) {
        const title = el('h3', rooms.join(' and ') + ' · ' + selectedModel + ' · ' +
          (room.topology === 'three-way' ? 'Three rooms' : 'Two rooms') + ' · ' + portCount + ' port Catalyst');
        const preview = el('img', '', 'readiness-diagram-preview');
        preview.src = wiringDiagramImages[diagramName];
        preview.alt = 'Wiring diagram reference for ' + title.textContent;
        preview.loading = 'lazy';
        const previewButton = button('', () => openViewer(fullWiringDiagramImages[diagramName], title.textContent, preview.alt));
        previewButton.classList.add('readiness-diagram-open');
        previewButton.setAttribute('aria-label', 'Open larger wiring diagram: ' + title.textContent);
        previewButton.setAttribute('aria-haspopup', 'dialog');
        previewButton.append(preview);
        diagram.append(title, previewButton, link('Open or download the wiring diagram', diagramUrl));
      } else {
        diagram.append(
          el('h3', rooms.join(' and ') + ' · Codec Pro'),
          el('p', 'The repository does not publish a dedicated Codec Pro wiring diagram. Follow the applicable installation guide for this Codec.'),
          link('Cloud and Hybrid installation guide', repository + '/blob/' + reference + '/CloudInstallationGuide.pdf'),
          link('Premise installation guide', repository + '/blob/' + reference + '/PremiseInstallationGuide.pdf'),
        );
      }
      panel.append(diagram);
    } else if (room.switchModel) {
      panel.append(el('p', 'Select the Codec model for the Primary Codec and every Node to display the available wiring references.', 'field-note'));
    }
    panel.append(viewer);

    const checks = el('div', '', 'readiness-checks');
    const checkbox = (id, statement, detail, current) => {
      const field = input('checkbox');
      field.id = 'readiness-' + id;
      field.required = true;
      field.checked = current;
      field.addEventListener('change', () => {
        readiness[id] = field.checked;
        render();
        document.getElementById('readiness-' + id)?.focus({ preventScroll: true });
      });
      const text = el('span', '', 'readiness-check-copy');
      const strong = el('strong', statement);
      strong.id = field.id + '-label';
      const description = el('span', detail, 'detail');
      description.id = field.id + '-detail';
      text.append(strong, description);
      field.setAttribute('aria-labelledby', strong.id);
      field.setAttribute('aria-describedby', description.id);
      const row = el('label', '', 'check-row readiness-check-row');
      row.append(field, text);
      checks.append(row);
    };
    checkbox('wiring', 'I confirm the Codecs, cameras, microphones, and room displays are connected according to the selected wiring references.',
      'Check each room’s supported Codec, camera, and Cisco Table or Ceiling Microphone Pro. The design supports up to eight Cisco Pro microphones total. If Booking Navigators are selected, confirm they are installed and their cabling is ready, but leave them disconnected from the Catalyst until prompted.', readiness.wiring);
    checkbox('placement', 'I confirm the cameras and microphones are installed and positioned for the intended room coverage.',
      'For ceiling microphones, center audience mics over the audience area and position a shared presenter mic near the combined-space center line.', readiness.placement);
    checkbox('displays', 'I confirm the displays and any required HDMI distribution equipment are connected for the planned display count.',
      'The repository diagrams show two displays; for a single display, follow the README guidance to omit the second output and distribution equipment.', readiness.displays);
    checkbox('usb', 'I confirm that I have a 4 GB USB drive available for switch preparation.',
      'The switch preparation step uses a 4 GB FAT32 partition with the matching ciscortr.cfg at the root of the drive.', readiness.usb);
    checkbox('switch', 'I confirm that the Catalyst switch is factory fresh and powered down.',
      'The installer will guide the switch preparation and power-up sequence after sign-in.', readiness.switch);
    panel.append(el('h2', 'Confirm installation readiness'), checks);
  }

  async function verifySelected(signal) {
    const selection = catalog.releases.find(({ tag }) => tag === releaseTag);
    if (!selection) throw new Error('Choose a Blueprint release.');
    return verifyRelease(catalogUrl, selection, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  }

  function verifyArchitectureRelease() {
    return run('Verifying release assets…', async (signal) => {
      release = await verifySelected(signal);
      notice = '';
    });
  }

  function loadCatalog() {
    catalogLoad = run('Fetching Blueprint releases from GitHub…', async (signal) => {
      catalog = await fetchCatalog(catalogUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      releaseTag = catalog.releases[0]?.tag ?? '';
      if (releaseTag) release = await verifySelected(signal);
      notice = releaseTag ? '' : 'No compatible releases were packaged for this build.';
    });
    return catalogLoad;
  }

  function beginWebexSignIn() {
    if (!active || busy) return;
    signingInToWebex = true;
    void run('Waiting for Webex Sign-In…', async () => {
      try {
        await webex.signIn();
        clearWebexProfile();
        clearScope();
        inventory = undefined;
        query = '';
        notice = '';
      } finally {
        signingInToWebex = false;
      }
    });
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
      panel.append(button('Sign in to Collaboration Control Hub', beginWebexSignIn, { primary: true, disabled: !webex.configured }));
      if (!webex.configured) {
        panel.append(el('p', 'This installer address has no Webex integration configured. ' +
          'You can still open Collaboration Control Hub in a separate tab, or restart and choose Local Workflow.'));
        panel.append(link('Open Collaboration Control Hub', 'https://admin.webex.com/'));
      }
      return;
    }
    webexAccountCard(panel);
    const readiness = el('div', '', 'webex-readiness');
    const note = el('p', 'Make sure your device is registered and online before proceeding. ');
    note.append(link('Collaboration Control Hub', 'https://admin.webex.com/'));
    const ready = input('checkbox');
    ready.id = 'webex-devices-ready';
    ready.required = true;
    ready.checked = webexDevicesReady;
    const confirmation = el('label', '', 'webex-readiness-confirmation');
    const caption = el('span', 'All devices are registered and ready');
    markRequired(caption);
    confirmation.append(ready, caption);
    const error = el('p', 'Required before selecting devices.', 'required-field-error');
    error.id = 'webex-readiness-error';
    error.hidden = true;
    readiness.append(el('strong', 'Device readiness'), note, confirmation, error);
    ready.setAttribute('aria-describedby', error.id);
    ready.addEventListener('change', () => {
      webexDevicesReady = ready.checked;
      render();
      root.querySelector('#webex-devices-ready')?.focus({ preventScroll: true });
    });
    panel.append(readiness, button(inventory ? 'Refresh Devices' : 'Fetch Devices', () => void run('Reading devices…', async (signal) => {
      const next = await api.inventory(room.experience, signal);
      signal.throwIfAborted();
      const changed = scope().some((old, i) => {
        if (!old) return false;
        const nextDevice = next.devices.find(({ id }) => id === assignments[i]);
        return !sameWebexTarget(nextDevice, old);
      });
      inventory = next;
      if (changed) clearScope();
      notice = inventory.partial;
    })));
    if (inventory) devicePicker(panel, requirements);
  }

  function webexRequiredSteps() {
    const steps = [];
    if (!webex.accessToken()) {
      return [webex.configured ? 'Sign in to Collaboration Control Hub.'
        : 'Start over and choose Local Workflow. Webex Sign-In is unavailable at this address.'];
    }
    if (!webexDevicesReady) steps.push('Check “All devices are registered and ready”.');
    if (!inventory) return [...steps, 'Fetch the device inventory.'];
    const [primary, ...nodes] = cloudScope();
    const selectedNodes = nodes.filter((device) => device?.selectable).length;
    const missingNodes = count() - 1 - selectedNodes;
    if (!primary?.selectable) steps.push('Select a Primary Codec.');
    if (missingNodes > 0) {
      steps.push('Select ' + missingNodes + (selectedNodes ? ' more' : '') + ' Node Codec' + (missingNodes === 1 ? '.' : 's.'));
    }
    if (inventory.devices.filter(({ selectable }) => selectable).length < count()) {
      steps.push('There are too few selectable Codecs for ' + softwareExperiences[room.experience].name +
        '. Check their Software Experience, online status, and xAPI access, then refresh the inventory.');
    }
    if (!steps.length && !completeScope()) steps.push('Select a different Codec for each role.');
    return steps;
  }

  function requiredSteps(panel) {
    switch (stage) {
      case architectureStage:
        return [
          ...(!release ? ['Select and verify a Blueprint release.'] : []),
          ...(!room.switchModel ? ['Select a Catalyst switch model.'] : []),
        ];
      case readinessStage:
        return [
          ...(readiness.codecModels.length !== count() || readiness.codecModels.some((model) => !supportedCodecModels.includes(model))
            ? ['Select the installed Codec model for the Primary Codec and every Node.'] : []),
          ...(!readiness.wiring ? ['Confirm that the room is installed and wired according to the selected diagram.'] : []),
          ...(!readiness.placement ? ['Confirm camera and microphone placement.'] : []),
          ...(!readiness.displays ? ['Confirm the display and HDMI distribution setup.'] : []),
          ...(!readiness.usb ? ['Confirm that a 4 GB USB stick is available for switch preparation.'] : []),
          ...(!readiness.switch ? ['Confirm that the Catalyst switch is factory fresh and powered down.'] : []),
        ];
      case webexSignInStage:
        return webexRequiredSteps();
      case accountCheckStage:
        return accountSelectionConfirmed ? [] : ['Create the selected local administrator accounts or choose Use Existing Accounts.'];
      case localSignInStage:
        return sessions.length === count() && sessions.every(Boolean) ? [] : [
          ...([...panel.querySelectorAll('input:required')].some((field) => field.validity.valueMissing)
            ? ['Complete the marked Codec details and administrator credentials.'] : []),
          'Connect and verify the serial number and administrator access for each Codec.',
        ];
      case validationStage: {
        if (!validations) return ['Read Codec settings on every Codec.'];
        const pending = validations.flatMap((check, i) => codecReady(check) ? [] : [role(i)]);
        return pending.length ? ['Resolve the validation issues for ' + pending.join(', ') + ' and read the Codec settings again.'] : [];
      }
      case switchConfigurationStage:
        return [
          ...(!usbPrepared ? ['Confirm that you prepared the USB drive with the matching ciscortr.cfg.'] : []),
          ...(!usbInstalled ? ['Confirm that you installed the matching configuration from USB.'] : []),
          ...(switchResult?.state !== 'verified' ? ['Read Catalyst through the Primary Codec and verify the running configuration.'] : []),
          ...(!switchSaved && switchResult?.state === 'verified' ? [canWrite()
            ? 'Review and save the Catalyst startup configuration.'
            : 'Saving the Catalyst startup configuration requires a build that enables installation writes.'] : []),
        ];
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
      const missing = path.slice(1, path.indexOf(nextStage())).find((index) =>
        index === choiceStage ? !mode : !done[index]);
      if (missing !== undefined) {
        steps.push('Complete ' + (missing === choiceStage ? 'workflow selection' : stageNames[missing]) + ' before continuing.');
      }
    }
    summary.hidden = !steps.length;
    if (steps.length) {
      const title = el('h2', 'Complete these required steps');
      title.id = 'required-steps-title';
      summary.replaceChildren(title, list(steps));
    }
    for (const field of panel.querySelectorAll(':required')) {
      const invalid = showRequirements && !field.disabled && field.validity.valueMissing && !field.closest('details:not([open])');
      if (invalid) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    }
    const readinessError = panel.querySelector('#webex-readiness-error');
    if (readinessError) readinessError.hidden = !showRequirements || webexDevicesReady;
    for (const roleHeader of panel.querySelectorAll('[data-missing-role]')) {
      roleHeader.classList.toggle('required-role-missing', showRequirements && roleHeader.dataset.missingRole === 'true');
    }
  }

  function devicePicker(panel, requirements) {
    const visible = [...inventory.devices]
      .sort((left, right) => Number(right.selectable) - Number(left.selectable) || Number(right.compatible) - Number(left.compatible));
    if (!visible.length) {
      panel.append(el('p', 'No video devices found. Check device registration and xAPI access in Collaboration Control Hub.'));
      return;
    }

    const search = input('search', query);
    const searchField = el('div', '', 'device-search');
    const searchHint = el('p', 'Search by name, model, Software Experience, IP address, serial number, or tag.', 'device-inventory-meta');
    searchHint.id = 'device-search-hint';
    search.setAttribute('aria-describedby', searchHint.id);
    searchField.append(label('Search devices', search), searchHint);
    const requiredNodes = count() - 1;
    const picker = el('div', '', 'device-inventory');
    const columns = el('div', '', 'device-inventory-columns');
    const primaryCount = el('span');
    const nodeCount = el('span');
    const primaryLabel = el('span');
    const nodeLabel = el('span');
    primaryCount.append(primaryLabel);
    nodeCount.append(nodeLabel);
    markRequired(primaryCount);
    markRequired(nodeCount);
    columns.setAttribute('aria-live', 'polite');
    const deviceCount = el('span', '', 'device-inventory-count');
    columns.append(deviceCount, primaryCount, nodeCount);
    const rows = el('ul', '', 'device-inventory-rows');
    rows.setAttribute('aria-label', 'Video devices');
    const empty = el('p', 'No matching devices.', 'device-inventory-meta');
    picker.append(searchField, columns, rows, empty);
    panel.append(picker);

    function showDevices(focusId, focusRole) {
      const [primary, ...nodes] = assignments;
      const selected = cloudScope();
      const term = query.trim().toLowerCase();
      const roles = [
        { name: 'Primary', asPrimary: true, full: Boolean(primary) },
        { name: 'Node', asPrimary: false, full: nodes.length >= requiredNodes },
      ];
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
        const zoomRooms = device.softwareExperience === 'zoom';
        const incompatibleModel = device.softwareExperience === room.experience && !device.compatible;
        const logo = platformLogo(experience.logo, {
          className: 'device-experience-logo', alt: zoomRooms ? '' : experience.name,
        });
        const status = el('span', device.status, 'device-inventory-status');
        status.dataset.tone = device.status === 'Offline' ? 'negative' : device.status === 'Online with issues' ? 'warning' : 'positive';
        title.append(logo, el('strong', device.name), status);
        if (zoomRooms) {
          const platformStatus = el('span', experience.name + ' · Unsupported', 'device-inventory-status');
          platformStatus.dataset.tone = 'negative';
          title.append(platformStatus);
        } else if (incompatibleModel) {
          const incompatible = el('span', 'Incompatible', 'device-inventory-status');
          incompatible.dataset.tone = 'negative';
          title.append(incompatible);
        }
        details.append(title, el('p', [device.product, device.serial, device.ip].filter(Boolean).join(' · '), 'device-inventory-meta'));
        if (device.tags.length) details.append(el('p', device.tags.join(' · '), 'device-inventory-meta'));
        if (incompatibleModel) {
          details.append(el('p', 'Not compatible with Divisible Workspace Blueprint', 'device-inventory-meta'));
        }
        row.append(details);
        row.dataset.selectable = String(device.selectable);

        const duplicate = selected.some((other) => other && (other.serial === device.serial || other.host === device.host));
        for (const { name, asPrimary, full } of roles) {
          const pressed = asPrimary ? slot === 0 : slot > 0;
          const text = pressed && !asPrimary ? role(slot) : name;
          const toggle = button(text, () => {
            function assign(index) {
              if (!webexDevicesReady || !device.selectable) return;
              const next = [primary, ...nodes];
              if (pressed && index > 0) next.splice(index, 1);
              else next[index] = pressed ? undefined : device.id;
              assignments = next;
              resetEvidence();
              showDevices(device.id, name);
              showSelection();
              const done = completion();
              renderRail(done);
              renderActions(done);
            }

            if (pressed) assign(slot);
            else if (!full) assign(asPrimary ? 0 : nodes.length + 1);
            else if (asPrimary) {
              confirmAction('Replace Primary Codec?', [], () => assign(0), {
                confirmLabel: 'Replace Primary',
                content: replacementSummary([['Current Primary', selected[0]], ['New Primary', device]]),
              });
            } else if (requiredNodes > 1) {
              confirmAction('Replace a Node?', [], (value) => assign(Number(value)), {
                content: replacementSummary([['New Node', device]]),
                choices: selected.slice(1).map((current, i) => [String(i + 1), 'Replace ' + role(i + 1), false, current.name]),
              });
            } else {
              confirmAction('Replace Node 1?', [], () => assign(1), {
                content: replacementSummary([['Current Node 1', selected[1]], ['New Node 1', device]]),
                choices: [['confirm', 'Replace Node 1']],
              });
            }
          }, { disabled: !webexDevicesReady || !device.selectable || (!pressed && duplicate) });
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
      primaryLabel.textContent = 'Primary ' + Number(Boolean(primary)) + ' of 1';
      nodeLabel.textContent = (requiredNodes === 1 ? 'Node ' : 'Nodes ') + nodes.length + ' of ' + requiredNodes;
      primaryCount.dataset.missingRole = String(!primary);
      nodeCount.dataset.missingRole = String(nodes.length < requiredNodes);
      updateRequirements(requirements);
    }

    search.addEventListener('input', () => { query = search.value; showDevices(); });
    showDevices();
    showSelection();
  }

  function readCredentials(readers) {
    const captured = readers.map((read) => read());
    const credentials = accountMode === 'common' ? Array.from({ length: count() }, () => captured[0]) : captured;
    if (credentials.some(({ username, password }) => !username || username.includes(':') || !password)) {
      throw new Error('Enter a username without a colon and a password for every selected Codec.');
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

  function credentialMode(panel) {
    panel.append(optionGroup('Credentials to use for Local Sign-In', 'credential-mode', [
      { value: 'common', name: 'Common account' },
      { value: 'distinct', name: 'Distinct accounts' },
    ], accountMode, {
      onChange: (value) => {
        accountMode = value;
        usernames = [];
        disconnect();
        render();
        document.getElementById('credential-mode-' + value)?.focus({ preventScroll: true });
      },
    }));
  }

  function accountStage(panel) {
    function nextAccountAction(users) {
      if (!users.length) return ['Create an Admin', 'Create a local account, assign it the Admin role, and leave it active.'];
      if (users.some(({ rolesKnown }) => !rolesKnown)) return ['Verify Admin role', 'Verify an account’s Admin role and active status in the Codec web interface.'];
      const isAdmin = (user) => user.roles.some((value) => value.toUpperCase() === 'ADMIN');
      if (users.some((user) => !user.active && isAdmin(user))) return ['Activate an Admin', 'Activate an existing account with the Admin role.'];
      if (users.some((user) => user.active && !isAdmin(user))) return ['Assign Admin role', 'Assign the Admin role to an active local account.'];
      return ['Create an Admin', 'Create a local account, assign it the Admin role, and leave it active.'];
    }

    panel.append(el('p', 'Every Codec needs an active local administrator before Local Sign-In.'));
    panel.append(button(accounts ? 'Refresh local administrators' : 'Check local administrators', () => void run('Reading local accounts…', async (signal) => {
      const checked = await inspectAccounts(api, scope(), signal);
      signal.throwIfAborted();
      accounts = checked;
      notice = '';
    }), { disabled: !completeScope() }));
    if (accounts) {
      const selected = scope();
      const cards = el('div', '', 'local-account-results');
      accounts.forEach(({ ready, checked, accounts: users = [] }, i) => {
        const device = selected[i];
        const [action, guidance] = checked && !ready ? nextAccountAction(users) : ['', ''];
        const state = el('span', checked ? (ready ? 'Ready' : action) : 'Unavailable', 'local-account-state');
        state.dataset.state = checked ? (ready ? 'ready' : 'action-needed') : 'unavailable';
        const card = codecAccountCard(device, i, state);
        card.append(el('h4', 'Local accounts' + (checked ? ' · ' + users.length : '')));
        if (!checked) {
          card.append(el('p', 'Could not read the account list. Check xAPI access, then try again.', 'local-account-empty'));
        } else if (!users.length) {
          card.append(el('p', 'No local accounts were returned.', 'local-account-empty'));
        } else {
          const userList = el('ul', '', 'local-account-users');
          users.forEach(({ username, roles: userRoles, active, rolesKnown }) => {
            const user = el('li', '', 'local-account-user');
            const details = el('div', '', 'local-account-user-details');
            details.append(el('strong', username));
            const roleText = rolesKnown ? (userRoles.length ? userRoles.join(', ') : 'No role assigned') : 'Role not verified';
            details.append(el('span', roleText, 'local-account-user-role'));
            const activeState = el('span', active ? 'Active' : 'Inactive', 'local-account-user-state');
            activeState.dataset.active = String(active);
            user.append(details, activeState);
            userList.append(user);
          });
          card.append(userList);
        }
        if (guidance) card.append(el('p', guidance, 'local-account-guidance'));
        if (!ready && device?.host) card.append(link('Open codec web interface', 'https://' + device.host));
        if (accountMessages[i]) card.append(el('p', accountMessages[i], 'local-account-message'));
        cards.append(card);
      });
      panel.append(cards);
    } else if (accountMessages.length) {
      panel.append(list(accountMessages.map((message, i) => role(i) + ' · ' + message)));
    }

    const targets = scope();
    const choices = [
      { value: 'add-common', name: 'Add Common Account' },
      { value: 'add-distinct', name: 'Add Distinct Accounts' },
      { value: 'existing', name: 'Use Existing Accounts' },
    ];
    const group = optionGroup('Credentials to use for Local Sign-In', 'cloud-account-choice', choices, cloudAccountChoice, {
      description: 'The installer uses local administrator credentials to sign in to each Codec, verify its identity, and prepare the installation. The Blueprint runtime account is configured separately.',
      onChange: (value) => {
        if (sessions.length) disconnect();
        cloudAccountChoice = value;
        accountMode = value === 'add-common' ? 'common' : 'distinct';
        signInCredentials = undefined;
        accountSelectionConfirmed = value === 'existing';
        usernames = [];
        render();
        document.getElementById('cloud-account-choice-' + value)?.focus({ preventScroll: true });
      },
    });
    group.classList.add('cloud-account-options');
    panel.append(group);

    if (cloudAccountChoice === 'existing') {
      const warning = el('div', '', 'local-account-warning');
      warning.append(el('p', 'A dedicated DWS account makes audit logs easier to trace. Use a separate account for each integration and user.'));
      if (!accounts) {
        warning.append(el('p', 'Make sure an active Admin account is ready on every Codec. Use Check local administrators to verify the accounts.'));
      }
      panel.append(warning);
      return;
    }

    if (accountSelectionConfirmed) {
      const prepared = el('div', '', 'local-account-prepared');
      prepared.append(el('strong', signInCredentials ? 'Credentials ready for Local Sign-In' : 'Account choice confirmed'));
      prepared.append(el('p', usernames.map((username, i) => role(i) + ' · ' + username).join('  /  ')));
      prepared.append(button('Change account choice', () => {
        if (sessions.length) disconnect();
        signInCredentials = undefined;
        accountSelectionConfirmed = false;
        render();
      }));
      panel.append(prepared);
      return;
    }

    const options = { username: newAccountUsername, newAccount: true };
    let readers;
    if (accountMode === 'common') {
      readers = [commonCredentialCard(panel, 'New DWS administrator for all Codecs', options)];
    } else {
      const cards = el('div', '', 'local-account-results codec-credential-cards');
      readers = Array.from({ length: count() }, (_, i) => {
        const card = codecAccountCard(targets[i], i);
        cards.append(card);
        return credentialInputs(card, options);
      });
      panel.append(cards);
    }
    panel.append(el('p', 'Use at least ' + minimumPasswordLength + ' characters. Your Codecs may enforce additional password rules.', 'field-note'));
    panel.append(button('Review and create accounts', () => takeCredentials(() => readCredentials(readers), (credentials) => {
      confirmAction('Create these local administrator accounts?', targets.map((device, i) =>
        role(i) + ' · ' + device.name + ' · ' + credentials[i].username), () => {
        void run('Creating accounts and reading them back…', async (signal) => {
          const outcome = await provisionAccounts(api, targets, credentials, signal);
          signal.throwIfAborted();
          const refreshed = accounts ? await inspectAccounts(api, targets, signal) : undefined;
          signal.throwIfAborted();
          accounts = refreshed;
          accountMessages = outcome.map(({ message }) => message);
          const ready = outcome.every(({ verified }) => verified);
          usernames = ready ? credentials.map(({ username }) => username) : [];
          signInCredentials = ready ? credentials : undefined;
          accountSelectionConfirmed = ready;
          if (!ready) disconnect();
          notice = ready ? 'Dedicated accounts created and verified. Continue to Local Sign-In.'
            : 'Some accounts could not be verified. Review the device results and try again.';
        });
      });
    }), { primary: true, disabled: !completeScope() }));
  }

  function codecAddressInputs(card, index) {
    const draft = localDraft[index];
    const host = input('text', draft?.host);
    const serial = input('text', draft?.serial);
    host.autocapitalize = 'none';
    serial.autocapitalize = 'characters';
    const remember = () => { localDraft[index] = { host: host.value, serial: serial.value }; };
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
    const interrupted = new Set();
    const opened = await Promise.all(targets.map(async (target, i) => {
      let session;
      try {
        session = await openCodecSession(connect, { ...credentials[i], host: target.host }, {
          signal, enableDeployment: canWrite(),
          onDisconnect: () => {
            interrupted.add(i);
            if (!active || sessions[i] !== session) return;
            const returningFromTest = stage === deploymentIndex && testStep >= 0 &&
              testStep < roomStateScenarios(count() === 3).length;
            busy?.abort();
            busy = undefined;
            disconnect();
            stage = localSignInStage;
            notice = role(i) + ' disconnected. Sign in to the selected Codecs again.' +
              (returningFromTest ? ' Use the Primary Room Navigator to return the room to Split.' : '');
            failed = true;
            render(true);
          },
        });
        const [serial, macros] = await Promise.all([session.readIdentity(), session.readMacroInventory()]);
        if (signal.aborted || !serial || normalizeSerial(serial) !== target.serial) {
          session.close();
          return { message: 'Observed serial did not match the expected serial.' };
        }
        if (!macros) {
          session.close();
          return { message: 'Serial matched, but administrator macro access could not be verified.' };
        }
        return { session, message: 'Serial and administrator access verified.' };
      } catch {
        session?.close();
        return { message: 'Could not sign in. Check network access, certificate trust and credentials.' };
      }
    }));
    const verified = !interrupted.size && opened.every(({ session }) => Boolean(session));
    if (signal.aborted || !verified) opened.forEach(({ session }) => session?.close());
    if (signal.aborted) return;
    sessions = verified ? opened.map(({ session }) => session) : [];
    signInResults = opened.map(({ message }, i) => interrupted.has(i) ? 'Connection was lost. Reconnect and try again.' : message);
    if (verified && mode === 'cloud') signInCredentials = undefined;
    if (mode === 'local') localScope = verified ? targets : [];
    notice = verified ? 'All selected Codec identities verified.' : 'Resolve the Codec connection issues and retry.';
    failed = !verified;
  }

  function localStage(panel) {
    panel.append(el('p', 'Connect to each Codec over the local network. Trust its HTTPS certificate in the Codec Web UI and allow browser local network access if prompted.'));
    const cloud = mode === 'cloud';
    const connected = sessions.length > 0;
    const showCredentials = !connected && !simulation;
    const common = accountMode === 'common';
    if (showCredentials && !cloud) credentialMode(panel);

    const devices = scope();
    const addressReaders = [];
    const credentialReaders = [];
    const cards = el('div', '', 'local-account-results codec-credential-cards');
    const signInDefaults = (i) => ({
      username: usernames[i],
      password: busy ? undefined : signInCredentials?.[i]?.password,
    });
    for (let i = 0; i < count(); i += 1) {
      const device = devices[i];
      const card = codecAccountCard(cloud ? device : { host: device?.host, serial: device?.serial }, i);
      if (!cloud && !connected) addressReaders.push(codecAddressInputs(card, i));
      if (showCredentials && !common) credentialReaders.push(credentialInputs(card, signInDefaults(i)));
      if (signInResults[i]) card.append(el('p', signInResults[i], 'local-account-message'));
      cards.append(card);
    }
    panel.append(cards);
    if (showCredentials && common) {
      credentialReaders.push(commonCredentialCard(panel, 'Local administrator for all Codecs', signInDefaults(0)));
    }

    if (connected) {
      panel.append(button('Disconnect all Codecs', () => { disconnect(); render(); }));
      return;
    }
    if (simulation) {
      panel.append(button('Connect simulated Codecs', connectSimulatedDevices, { primary: true }));
      return;
    }
    panel.append(button('Connect and verify serial numbers', () => takeCredentials(() => {
      const targets = cloud ? devices : readCodecAddresses(addressReaders);
      return { targets, credentials: readCredentials(credentialReaders) };
    }, ({ targets, credentials }) => {
      void run('Connecting to each selected Codec…', (signal) => connectScope(targets, credentials, signal));
    }), { primary: true, disabled: cloud && !completeScope() }));
    if (signInCredentials) panel.append(button('Change account selection', () => showStage(accountCheckStage)));
  }

  function readCodec(index) {
    return inspectCodec(devices()[index], sessions[index], index, room);
  }

  async function readCodecs(signal) {
    const fresh = await Promise.all(sessions.map((_, index) => readCodec(index)));
    signal.throwIfAborted();
    return fresh;
  }

  function codecStage(panel) {
    panel.append(el('p', 'Compare the observed hardware and Cisco Rooms baseline with the selected release. Required settings must be verified on every Codec.'));
    panel.append(button('Read Codec settings', () => void run('Reading required settings…', async (signal) => {
      validations = await readCodecs(signal);
      clearSwitch();
      notice = '';
    })));
    if (!validations) return;
    const changes = [];
    validations.forEach(({ observed, settings, issues }, i) => {
      panel.append(el('h2', role(i)), el('p', [codecModel(observed.platform), observed.roomOs].filter(Boolean).join(' · ')));
      const observedModel = codecModel(observed.platform);
      if (supportedCodecModels.includes(observedModel) && observedModel !== modelChoices[i]) {
        panel.append(
          el('p', 'The observed model is ' + observedModel + ', while Room Readiness lists ' + (modelChoices[i] || 'no model') + '.'),
          button('Use observed model: ' + observedModel, () => {
            modelChoices[i] = observedModel;
            readiness.codecModels[i] = observedModel;
            readiness.wiring = false;
            validations = undefined;
            clearSwitch();
            notice = 'Model selection updated. Review the wiring references and confirm Room Readiness again.';
            stage = readinessStage;
            showRequirements = false;
            window.scrollTo(0, 0);
            render(true);
          }),
        );
      }
      panel.append(list([...settings.map(({ path, expected, current, state }) =>
        path + ' · ' + state + ' · ' + (current ?? 'Unavailable') + ' → ' + expected), ...issues]));
      for (const { path, current, expected, state } of settings) {
        if (state === 'mismatched') changes.push(role(i) + ' · ' + path + ' · ' + current + ' → ' + expected);
      }
    });
    if (!changes.length) return;
    panel.append(el('p', 'To correct these settings manually, open Configuration in each Codec Web UI, set the required values, then read the settings again.'));
    const safe = validations.every(({ settings, issues }) => !issues.length && settings.every(({ state }) => state !== 'unavailable'));
    panel.append(button('Review corrections', () => confirmAction('Apply these Codec configuration changes?', changes, () => {
      const reviewed = validations;
      void run('Applying and verifying Codec settings…', async (signal) => {
        const messages = [];
        for (const [i, item] of reviewed.entries()) {
          signal.throwIfAborted();
          try { await applyCodecCorrections(sessions[i], () => readCodec(i), item, signal); }
          catch (error) { messages.push(role(i) + ' · ' + error.message); }
        }
        validations = await readCodecs(signal);
        clearSwitch();
        notice = messages.join(' ') || 'Required settings read back successfully.';
        failed = messages.length > 0;
      });
    }), { disabled: !safe || !canWrite() }));
  }

  function switchStage(panel) {
    const items = prerequisites({ ...room, prerequisiteRef: release.prerequisiteRef });
    const file = items.find(({ id }) => id === 'switch-usb').links[0];
    const guide = installationGuide(room.registration, release.prerequisiteRef);
    panel.append(el('p', 'Prepare the switch USB drive and install its matching configuration with the Codecs off. Then reconnect the Codecs and verify the running Catalyst configuration here.'));
    panel.append(link(file.label, file.href), el('br'), link(guide.label, guide.href));
    const preparation = input('checkbox');
    preparation.checked = usbPrepared;
    preparation.addEventListener('change', () => {
      clearSwitch();
      usbPrepared = preparation.checked;
      render();
    });
    const preparationRow = label('I copied the matching ciscortr.cfg to the root of a 4 GB FAT32 USB drive.', preparation, { required: true });
    preparationRow.className = 'scheduler-toggle';
    panel.append(preparationRow);
    const check = input('checkbox');
    check.checked = usbInstalled;
    check.disabled = !usbPrepared;
    check.addEventListener('change', () => {
      const prepared = usbPrepared;
      clearSwitch();
      usbPrepared = prepared;
      usbInstalled = check.checked;
      render();
    });
    const row = label('I installed the matching configuration from USB.', check, { required: true });
    row.className = 'scheduler-toggle';
    panel.append(row);
    const read = simulation
      ? () => simulation.switchCredentials
      : credentialFields(panel, 'Catalyst RESTCONF credentials');
    if (simulation) panel.append(el('p', 'Using the simulated Catalyst RESTCONF response.'));
    panel.append(button('Read Catalyst through the Primary Codec', () => takeCredentials(() => {
      const credentials = read();
      if (!credentials.username || credentials.username.includes(':') || !credentials.password) throw new Error('Enter the Catalyst RESTCONF username and password.');
      return credentials;
    }, (credentials) => {
      void run('Checking Catalyst running configuration…', async (signal) => {
        switchSaved = undefined;
        switchCredentials = undefined;
        clearReview();
        const result = await inspectCatalyst(sessions[0], credentials, room);
        signal.throwIfAborted();
        switchResult = result;
        if (result.state === 'verified') switchCredentials = credentials;
        notice = result.message;
        failed = result.state !== 'verified';
      });
    }), { disabled: !usbInstalled }));
    if (switchResult) panel.append(el('p', switchResult.message));
    if (switchResult?.state === 'verified') {
      panel.append(button('Review startup configuration save', () => confirmAction('Save the Catalyst startup configuration?', [
        switchResult.hostname + ' · ' + switchResult.model + ' · ' + switchResult.serial + ' · 169.254.1.254',
      ], () => void run('Saving the verified Catalyst configuration…', async (signal) => {
        switchSaved = undefined;
        if (await sessions[0].readActiveCalls() !== 0) throw new Error('The Primary Codec must be idle.');
        const saved = await persistCatalyst(sessions[0], switchCredentials, room, switchResult, signal);
        signal.throwIfAborted();
        switchSaved = saved;
        notice = 'The Catalyst acknowledged the startup configuration save and its running settings were rechecked.';
      })), { disabled: !canWrite() || Boolean(switchSaved) }));
    }
    if (switchSaved) panel.append(el('p', 'Startup configuration save confirmed.'));
  }

  function roomSettings(panel) {
    const form = el('form');
    form.autocomplete = 'off';
    const fields = el('div', '', 'configuration-fields');
    const primary = validations[0].observed;
    const microphones = new Map(primary.peripherals.filter(({ type, serial }) => type === 'AudioMicrophone' && serial)
      .map(({ serial, name }) => ['ip:' + serial, (name || 'Cisco IP microphone') + ' · ' + serial]));
    const defaultMic = simulation ? 'ip:SIM-MIC-1' : '';
    const mic = select([['', 'Select the presenter microphone'], ...microphones, ['usb', 'USB'], ['analog', 'Analog']], defaultMic);
    if (simulation && microphones.has(defaultMic)) mic.value = defaultMic;
    const automation = select(['On', 'Off'], 'On');
    const ducking = input('checkbox');
    ducking.disabled = true;
    mic.addEventListener('change', () => {
      ducking.disabled = !['usb', 'analog'].includes(mic.value);
      if (ducking.disabled) ducking.checked = false;
    });
    const pin = input('password', simulation?.pin ?? '');
    pin.inputMode = 'numeric';
    pin.maxLength = 12;
    fields.append(label('Presenter microphone', mic, { required: true }),
      label('Camera automation', automation, { required: true }), label('Advanced Settings PIN', pin, { required: true }));
    form.append(fields);
    const audio = label('Enable microphone ducking', ducking);
    audio.className = 'scheduler-toggle';
    form.append(audio);
    const nodes = devices().slice(1).map((node, index) => {
      const group = el('fieldset', '', 'codec-settings');
      const roomAlias = input('text', node.name);
      const displays = select([['1', 'One display'], ['2', 'Two displays']], '1');
      const presenter = select(['None', 'IP', 'HDMI'], 'None');
      const nodeFields = el('div', '', 'configuration-fields');
      nodeFields.append(label('Room alias', roomAlias, { required: true }),
        label('Displays', displays, { required: true }), label('Presenter PTZ connection', presenter));
      group.append(el('legend', role(index + 1)), nodeFields);
      form.append(group);
      return () => ({ ...node, alias: roomAlias.value.trim(), displays: displays.value, presenter: presenter.value });
    });
    form.append(el('p', 'The current Blueprint runtime requires a single local administrator credential shared by the Node Codecs.'));
    const readNodes = simulation
      ? () => simulation.nodeCredentials
      : credentialFields(form, 'Blueprint runtime account on the Node Codecs');
    if (simulation) form.append(el('p', 'Using simulated Node and Catalyst credentials.'));
    function capture() {
      const settings = { nodes: nodes.map((get) => get()), microphoneSource: mic.value, automation: automation.value, ducking: ducking.checked };
      const creds = { nodes: readNodes(), switch: simulation?.switchCredentials ?? switchCredentials, pin: pin.value };
      pin.value = '';
      if (!settings.microphoneSource || !/^\d{1,12}$/.test(creds.pin) || !creds.nodes.username ||
          creds.nodes.username.includes(':') || !creds.nodes.password || settings.nodes.some(({ alias }) => !alias)) {
        throw new Error('Select a microphone and enter all room aliases, the numeric PIN and the shared Node account.');
      }
      for (const node of settings.nodes) {
        if (node.model === 'Codec Pro' && node.presenter === 'IP') throw new Error('Codec Pro requires HDMI for Presenter PTZ.');
        if (node.model === 'Codec EQ' && node.displays === '2' && node.presenter === 'HDMI') throw new Error('Codec EQ with two displays requires IP for Presenter PTZ.');
      }
      return { settings, creds };
    }
    form.addEventListener('submit', (event) => event.preventDefault());
    form.append(button('Review deployment and check macro capacity', () => takeCredentials(capture, ({ settings, creds }) => {
      void run('Checking the planned macros against each Codec’s capacity…', async (signal) => {
        clearReview();
        const fresh = await readCodecs(signal);
        if (!fresh.every(codecReady)) {
          validations = fresh;
          clearSwitch();
          stage = validationStage;
          throw new Error('Codec validation changed. Review the new readings before deploying.');
        }
        const reviewed = { target: devices()[0], room: { ...room }, settings, primary: fresh[0].observed,
          nodeChecks: fresh.slice(1).map(({ observed }) => ({ observed })), release };
        const plans = roomPlan(reviewed, creds);
        const capacity = await Promise.all(plans.map((plan, i) =>
          checkMacroCapacity(sessions[i], fresh[i].observed.macros, plan.macros)));
        signal.throwIfAborted();
        review = { reviewed, creds, capacity };
        notice = capacity.every(({ state }) => state === 'verified') ? 'Review the Codec changes below.' : 'Resolve the macro capacity checks before deploying.';
        failed = !capacity.every(({ state }) => state === 'verified');
      });
    }), { primary: true }));
    panel.append(form);
  }

  function deployReviewed() {
    const { reviewed, creds } = review;
    void run('Rechecking installation evidence before any deployment writes…', async (signal) => {
      installed = false;
      progress = [];
      testStep = -1;
      results = [];
      const reverified = await verifySelected(signal);
      if (!canVisit(deploymentIndex, completion()) || !usbInstalled || reviewed.release !== release ||
          JSON.stringify(reviewed.room) !== JSON.stringify(room)) {
        throw new Error('Installation evidence changed. Review the affected stages before deploying.');
      }
      if (mode === 'cloud') {
        const targets = scope();
        const currentScope = await Promise.all(targets.map(({ id }) => api.deviceDetails(id, signal)));
        signal.throwIfAborted();
        if (currentScope.some((device, i) => !sameWebexTarget(device, targets[i]))) {
          clearScope();
          inventory = undefined;
          stage = webexSignInStage;
          throw new Error('The Webex Device Scope changed. Fetch the inventory and select the Codecs again.');
        }
      }
      const fresh = await readCodecs(signal);
      if (!fresh.every(codecReady)) {
        validations = fresh;
        clearSwitch();
        stage = validationStage;
        throw new Error('Codec Validation changed. Review the new readings before deploying.');
      }
      const connections = [...sessions];
      const catalyst = switchSaved;
      const attempt = async () => deployRoom({
        reviewed, release: reverified, credentials: creds, signal, requireLogs: true, keepSessions: true,
        open: async (_target, i) => connections[i],
        validateSwitch: async (session) => {
          const updated = await inspectCatalyst(session, creds.switch, room);
          return updated.state === 'verified' && updated.serial === catalyst.serial &&
            updated.version === catalyst.version && updated.model === catalyst.model && updated.hostname === catalyst.hostname
            ? updated : { state: 'failed', message: 'The Catalyst no longer matches the saved switch validation.' };
        },
        onProgress: (event) => {
          if (signal.aborted) return;
          progress = progress.filter(({ label, stage }) => label !== event.label || stage !== event.stage);
          progress.push(event);
          render();
        },
      });
      const result = navigator.locks
        ? await navigator.locks.request('blueprint-installation', { ifAvailable: true }, (lock) => lock ? attempt() : null)
        : await attempt();
      signal.throwIfAborted();
      if (!result) throw new Error('A deployment is already running in this browser.');
      installed = result.state === 'verified';
      failed = !installed;
      notice = installed ? 'Macro readback, initialization and initial Split were verified on every Codec.' : (result.writeAttempted
        ? 'Deployment stopped after a write attempt. Inspect the Codec Web UIs and progress before making a new plan.'
        : 'Deployment stopped during preflight. No deployment writes were attempted.');
      review = { ...review, creds: undefined, attempted: true };
    });
  }

  function functionalTest(panel) {
    const scenarios = roomStateScenarios(count() === 3);
    const current = scenarios[testStep];
    const allSplit = scenarios.at(-1);
    const lines = results.flatMap(({ scenario, observed, good }) => [
      scenario.name + ' · ' + (good ? 'Verified' : 'Pending verification'),
      ...observed.map(({ state, calls }, i) => role(i) + ' · ' + (state || 'State unavailable') +
        ' · ' + (calls === 0 ? 'Idle' : calls ? 'Busy' : 'Call state unavailable')),
    ]);
    if (lines.length) panel.append(list(lines));

    if (testStep < 0) {
      panel.append(button('Check whether the room is idle', async () => {
        let idle = false;
        await run('Checking call state and initial Split on every Codec…', async (signal) => {
          const state = await observeRoomState(devices(), sessions);
          signal.throwIfAborted();
          idle = state.every(({ calls, state }) => calls === 0 && state === 'Split');
          if (!idle) throw new Error('Every selected Codec must report idle and Split before Combine/Split testing.');
          notice = 'The room is idle and Split.';
        });
        if (idle && active && stage === deploymentIndex && installed && !busy) {
          confirmAction('Begin the Combine and Split functional test?', [
            'Use Room Controls on the Primary Room Navigator to exercise each scenario.',
            'Check room audio and video on site and verify each state here before continuing.',
            'Finish with every room in Split.',
          ], () => { testStep = 0; render(); });
        }
      }, { primary: true }));
      return;
    }
    if (!current) {
      panel.append(el('p', 'Deployment Verification complete. The room ended in Split.', 'status'));
      panel.append(el('p', 'Configure Presenter Track on the Primary Codec if using presenter based camera automation.'));
      return;
    }

    panel.append(el('h2', current.name), el('p', 'Use Room Controls on the Primary Room Navigator, confirm the change there and allow the room to finish moving to the requested state.'));
    panel.append(button('Verify ' + current.name, () => void run('Reading room state on all Codecs…', async (signal) => {
      const observed = await observeRoomState(devices(), sessions);
      signal.throwIfAborted();
      const good = observed.length === current.expected.length &&
        observed.every(({ state, calls }, i) => state === current.expected[i] && calls === 0);
      results[testStep] = { scenario: current, observed, good };
      if (good) {
        testStep += 1;
        notice = current.name + ' verified on all Codecs.';
      } else {
        failed = true;
        notice = 'The required state is pending. Allow the room to finish and retry, or request Split for recovery.';
      }
    }), { primary: true }));
    panel.append(button('Request Split for recovery', () => confirmAction('Request a return to Split?', [
      'Confirm the request on the Primary Room Navigator. The test will start again once every Codec reports Split.',
    ], () => void run('Checking whether the room can return to Split…', async (signal) => {
      const observed = await observeRoomState(devices(), sessions);
      signal.throwIfAborted();
      if (observed.some(({ calls }) => calls !== 0)) throw new Error('Wait until all Codecs report idle before requesting Split.');
      if (!observed.every(({ state }, i) => state === allSplit.expected[i])) {
        const peripheral = validations[0].observed.peripherals.find(({ role }) => role === 'Controller')?.id;
        try { await sessions[0].requestSplit(peripheral); }
        catch { throw new Error('Could not request Split. Select Split on the Primary Room Navigator and check recovery again.'); }
        notice = 'Confirm Split on the Primary Room Navigator, then check recovery again to verify the final state.';
        return;
      }
      testStep = -1;
      results = [];
      notice = 'Recovery verified. Every Codec reports idle and Split.';
    }))));
  }

  function deploymentStage(panel) {
    if (!review && !installed) {
      roomSettings(panel);
      return;
    }
    if (review) {
      const plans = roomPlan(review.reviewed);
      for (const [i, plan] of plans.entries()) {
        const { state, message, activeNames } = review.capacity[i];
        panel.append(el('h2', plan.label), el('p', plan.host + ' · ' + plan.serial));
        panel.append(el('p', state + ' · ' + message), list([
          ...(activeNames ? ['Active after deployment: ' + (activeNames.join(', ') || 'None')] : []),
          ...plan.changes,
          ...plan.macros.map(({ name, role }) => name + ' · ' + role),
        ]));
      }
      if (!review.attempted) {
        panel.append(button('Edit room settings', () => { clearReview(); render(); }));
        panel.append(button('Review and confirm deployment', () => confirmAction('Deploy the reviewed Divisible Workspace Blueprint changes?',
          ['Release ' + release.tag, ...plans.map(({ label, host }) => label + ' · ' + host),
            'The installer will apply the listed settings, save and activate macros, and restart each Codec’s macro runtime.'],
          deployReviewed), { primary: true, disabled: !canWrite() || review.capacity.some(({ state }) => state !== 'verified') }));
      }
      if (review.attempted && !installed) panel.append(button('Prepare a new review', () => {
        clearReview();
        render();
      }));
    }
    if (progress.length) panel.append(el('h2', 'Deployment progress'), list(progress.map(({ label, stage, detail }) => label + ' · ' + stage + ' · ' + detail)));
    if (installed) functionalTest(panel);
  }

  async function tagDeploymentAndFinish(releaseTag) {
    if (!canTagDwsDevices() || !deploymentVerified()) return;
    let tagged = false;
    await run('Applying DWS tags to the verified Codecs…', async (signal) => {
      const errors = [];
      for (const device of cloudScope()) {
        try {
          const updated = await api.updateBlueprintTags(device, signal, releaseTag);
          signal.throwIfAborted();
          if (!sameWebexTarget(updated, device)) {
            throw new Error('The verified device changed.');
          }
          inventory.devices = inventory.devices.map((entry) => entry.id === updated.id ? updated : entry);
        } catch (error) {
          signal.throwIfAborted();
          errors.push(device.name + ' · ' + (error instanceof Error ? error.message : 'Could not verify DWS tags.'));
        }
      }
      if (errors.length) throw new Error('DWS tagging did not complete. ' + errors.join(' '));
      tagged = true;
    });
    if (tagged) returnHome();
  }

  function returnHome() {
    end();
    onExit();
  }

  function finishDeployment() {
    if (!canTagDwsDevices()) {
      returnHome();
      return;
    }
    const releaseTag = review.reviewed.release.tag;
    const description = el('div', '', 'dws-tag-description');
    description.append(
      el('p', 'DWS tags group these Codecs in Collaboration Control Hub. The version tag records the verified release.'),
      list([...blueprintTags, blueprintVersionTag(releaseTag)]),
    );
    confirmAction('Apply DWS tags?', [], (choice) => {
      if (choice === 'skip') returnHome();
      else void tagDeploymentAndFinish(releaseTag);
    }, { content: description, choices: [['add', 'Add Tags & Finish'], ['skip', 'Skip & Finish', false]] });
  }

  const renderStage = [architecture, readinessStageView, webexStage, accountStage, localStage, codecStage, switchStage, deploymentStage];

  function cloudIcon(className = 'workflow-cloud-icon') {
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

  function railStep(index, name, done, { cloud = false, onPath = true } = {}) {
    const item = el('li', '', 'workflow-rail-step');
    if (stage === index) item.setAttribute('aria-current', 'step');
    const completed = index === homeStage || (index === choiceStage && Boolean(mode)) || Boolean(done[index]);
    if (completed) item.classList.add('step-complete');

    const row = el('span', '', 'workflow-step-row');
    const marker = cloud ? cloudIcon() : el('span', completed ? '✓' : '•', 'workflow-step-marker');
    marker.setAttribute('aria-hidden', 'true');
    row.append(marker, el('span', name));
    if (completed || !onPath) row.append(el('span', completed ? ' Complete' : ' Not on this workflow', 'sr-only'));
    item.append(row);
    return item;
  }

  function signInBranch(done) {
    const fork = el('li', '', 'workflow-fork');
    const junction = el('div', 'Sign In', 'workflow-junction');
    const lanes = el('div', '', 'workflow-lanes');
    const cloud = el('div', '', 'workflow-lane workflow-lane-cloud');
    const local = el('div', '', 'workflow-lane workflow-lane-local');
    const localSelected = mode === 'local';
    const cloudLabel = el('span', 'Cloud', 'workflow-lane-label');
    if (localSelected) cloudLabel.append(el('span', ' Not selected', 'workflow-lane-note'));
    const cloudSteps = el('ol');
    cloudSteps.append(...[webexSignInStage, accountCheckStage].map((index) =>
      railStep(index, stageNames[index], done, { cloud: true, onPath: !localSelected })));
    cloud.append(cloudLabel, cloudSteps);
    const localLabel = el('span', 'Local', 'workflow-lane-label');
    if (localSelected) {
      const check = el('span', '✓', 'workflow-lane-check');
      check.setAttribute('aria-hidden', 'true');
      localLabel.prepend(check);
      localLabel.append(el('span', ' workflow selected', 'sr-only'));
    }
    local.append(localLabel);
    lanes.append(cloud, local);
    fork.append(junction, lanes);
    fork.dataset.route = mode;
    return fork;
  }

  function renderRail(done) {
    const steps = el('ol', '', 'workflow-track');
    steps.append(railStep(homeStage, 'Home', done), railStep(architectureStage, stageNames[architectureStage], done),
      railStep(readinessStage, stageNames[readinessStage], done), railStep(choiceStage, 'Choose workflow', done));
    if (mode) {
      steps.append(signInBranch(done));
      for (const index of sharedStages) steps.append(railStep(index, stageNames[index], done));
    }
    rail.replaceChildren(steps);
  }

  function renderActions(done) {
    const restart = button('Start over', restartInstallation, { danger: true });
    actions.replaceChildren(restart);
    if (stage === choiceStage) return;
    if (stage === webexSignInStage && busy && signingInToWebex) {
      const cancel = button('Cancel Webex Sign-In', webex.cancelSignIn);
      cancel.disabled = false;
      actions.append(cancel);
      return;
    }
    const next = nextStage();
    if (next !== undefined) {
      actions.append(button('Continue', advance, { primary: true }));
    } else if (done[stage]) {
      actions.append(button('Finish and return Home', finishDeployment, { primary: true }));
    }
  }

  function render(focus = false) {
    if (!active) return;
    const done = completion();
    if (!active) return;
    root.replaceChildren();
    const heading = el('h1', stage === choiceStage ? 'Choose an installation workflow' : stageNames[stage]);
    heading.tabIndex = -1;
    const header = el('div', '', 'page-heading');
    header.append(heading);
    root.append(header, architectureSummary());
    renderRail(done);
    renderActions(done);
    if (stage === choiceStage) {
      workflowChoice();
      if (focus) heading.focus();
      return;
    }

    const panel = el('div', '', 'panel workflow-panel');
    const requirements = el('section', '', 'step-requirements');
    requirements.id = 'required-steps';
    requirements.tabIndex = -1;
    requirements.setAttribute('aria-labelledby', 'required-steps-title');
    panel.append(requirements);
    renderStage[stage](panel, requirements);
    if (panel.querySelector('.required-marker')) {
      requirements.after(el('p', 'Fields marked * are required.', 'required-fields-note'));
    }
    updateRequirements(requirements);
    panel.addEventListener('input', () => { if (showRequirements) updateRequirements(requirements); });
    const message = el('p', notice, 'status');
    message.hidden = !notice;
    message.setAttribute('role', 'status');
    message.dataset.state = failed ? 'failed' : '';
    panel.append(message);
    if (busy) for (const element of panel.querySelectorAll('input, select, button')) element.disabled = true;
    root.append(panel);
    if (focus) heading.focus();
  }

  function start() {
    active = true;
    stage = architectureStage;
    room = defaultRoom();
    readiness = defaultReadiness(count());
    root.hidden = false;
    rail.hidden = false;
    actions.hidden = false;
    render(true);
    if (!catalog) loadCatalog();
    else if (!release && releaseTag) verifyArchitectureRelease();
  }

  function developerPages(pickedMode = 'local') {
    return [
      [homeStage, 'Home'],
      [architectureStage, stageNames[architectureStage]],
      [readinessStage, stageNames[readinessStage]],
      [choiceStage, 'Choose workflow'],
      ...(pickedMode === 'cloud' ? [webexSignInStage, accountCheckStage].map((index) => [index, stageNames[index]]) : []),
      ...sharedStages.map((index) => [index, stageNames[index]]),
    ];
  }

  function currentRoomStateScenarios(topology = room.topology) {
    return roomStateScenarios(topology === 'three-way');
  }

  function previewStage(index, pickedMode = 'local') {
    if (!Number.isInteger(index) || !developerPages(pickedMode).some(([page]) => page === index)) return false;
    if (active && (busy || (sessions.length && !simulation))) return false;
    if (index === homeStage) {
      end({ keepWebex: true });
      onExit();
      return true;
    }

    const started = !active;
    if (started) start();
    const pickedRoute = index === architectureStage || index === readinessStage || index === choiceStage
      ? undefined
      : (index === webexSignInStage || index === accountCheckStage ? 'cloud' : pickedMode);
    if (simulation && sessions.length && pickedRoute !== 'local') return false;
    if (!simulation) {
      resetRoute({ keepWebex: true });
      room = defaultRoom();
      readiness = defaultReadiness(count());
    }
    mode = pickedRoute;
    if (mode) room.registration = mode === 'cloud' ? 'cloud' : 'premise';
    stage = index;
    render(true);
    return true;
  }

  async function prepareSimulation(nextSimulation) {
    if (busy || sessions.length || !nextSimulation?.targets?.length) return false;
    const started = !active;
    if (started) start();
    if (!release && catalogLoad) await catalogLoad;
    if (!release) return false;
    resetRoute({ keepWebex: true });
    simulation = nextSimulation;
    mode = 'local';
    room = { ...defaultRoom(), topology: nextSimulation.topology, switchModel: nextSimulation.switchModel, registration: 'premise' };
    readiness = {
      ...defaultReadiness(count()),
      codecModels: nextSimulation.models?.length ? [...nextSimulation.models] : defaultReadiness(count()).codecModels,
      wiring: true,
      placement: true,
      displays: true,
      usb: true,
      switch: true,
    };
    modelChoices = [...nextSimulation.models];
    localDraft = nextSimulation.targets.map(({ host, serial }) => ({ host, serial }));
    stage = localSignInStage;
    render(true);
    return true;
  }

  function connectSimulatedDevices() {
    if (!active || !simulation || busy || sessions.length) return;
    void run('Connecting simulated Codecs…', async (signal) => {
      const opened = await Promise.all(simulation.targets.map(async (target, index) => {
        try {
          const session = await simulation.open(target, index);
          const [serial, macros] = await Promise.all([session.readIdentity(), session.readMacroInventory()]);
          if (signal.aborted || !serial || normalizeSerial(serial) !== normalizeSerial(target.serial) || !macros) {
            session.close();
            return { message: 'Simulated Codec identity or macro access did not verify.' };
          }
          return { session, message: 'Simulated serial and administrator access verified.' };
        } catch {
          return { message: role(index) + ' simulation failed to connect.' };
        }
      }));
      signal.throwIfAborted();
      if (opened.some(({ session }) => !session)) {
        opened.forEach(({ session }) => session?.close());
        signInResults = opened.map(({ message }) => message);
        throw new Error('Resolve the simulated Codec connection scenario and retry.');
      }
      sessions = opened.map(({ session }) => session);
      localScope = simulation.targets.map((target) => ({ ...target, serial: normalizeSerial(target.serial) }));
      signInResults = opened.map(({ message }) => message);
      notice = 'All simulated Codec identities verified.';
    });
  }

  function setSimulatedRoomState(states) {
    if (!simulation || !sessions.length || !Array.isArray(states) || states.length !== sessions.length) return false;
    simulation.setRoomStates(states);
    notice = 'Simulated room state updated.';
    render();
    return true;
  }

  function clearSimulation() {
    if (!simulation || busy) return false;
    end({ keepWebex: true });
    onExit();
    return true;
  }

  return {
    start,
    end,
    active: () => active,
    currentStage: () => active ? stage : homeStage,
    currentMode: () => mode ?? 'local',
    developerPages,
    previewStage,
    prepareSimulation,
    hasSimulation: () => Boolean(simulation),
    setSimulatedRoomState,
    clearSimulation,
    currentRoomStateScenarios,
  };
}
