import { connect } from 'jsxapi';
import { version as installerVersion } from '../package.json';
import './vendor/magnetic/token-theme-light-variables.css';
import './styles.css';
import { mountConfiguration } from './configuration.js';
import { normalizeHost, normalizeSerial, openCodecSession, primaryCompatibilityIssues, verifyNodeCodec } from './device.js';
import { setDropdownOptions } from './dropdown.js';
import {
  prerequisiteDependency, prerequisiteProgress, prerequisites,
  removeBlockedConfirmations, supportedSwitches,
} from './prerequisites.js';
import { loadLocalMacros, loadMainMacros } from './macro-source.js';
import { mountReadme } from './readme.js';
import { roomPlan } from './plan.js';
import { mountWorkflow } from './workflow.js';
import { installerAnalytics } from './analytics.js';

const byId = (id) => document.getElementById(id);
byId('footer-year').textContent = String(new Date().getFullYear());
byId('footer-version').textContent = installerVersion;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setStatus(node, state, message) {
  node.dataset.state = state;
  node.textContent = message;
  node.hidden = !message;
}

function externalLink({ label, href }) {
  const link = element('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

const pages = [...document.querySelectorAll('[data-page]')];
const steps = [...document.querySelectorAll('[data-step]')];
const completedPages = new Set();
let currentPage = 'home';

function renderSteps() {
  const activeIndex = steps.findIndex((step) => step.dataset.step === currentPage);
  for (const [index, button] of steps.entries()) {
    const active = index === activeIndex;
    const completed = !active && completedPages.has(button.dataset.step);
    button.disabled = index >= activeIndex;
    button.parentElement.classList.toggle('step-complete', completed);
    if (active) button.parentElement.setAttribute('aria-current', 'step');
    else button.parentElement.removeAttribute('aria-current');
    button.querySelector('.step-number').textContent = completed ? '✓' : String(index + 1);
  }
}

function showPage(name) {
  if (workflow?.active()) workflow.end();
  const index = pages.findIndex((page) => page.dataset.page === name);
  if (index < 0) return;
  currentPage = name;
  byId('preview-steps').hidden = name === 'home';
  byId('home-step').hidden = name !== 'home';
  for (const [position, page] of pages.entries()) {
    page.hidden = position !== index;
  }
  byId('home-actions').hidden = name !== 'home';
  renderSteps();
  if (name === 'configuration') renderConfigurationRoom();
  if (name === 'deployment') renderDeploymentReview();
  if (name === 'home' && (session || attempt)) clearConnection('', '');
  window.scrollTo(0, 0);
  pages[index].querySelector('h1').focus();
}

const topology = byId('topology');
const registration = byId('registration');
const switchModel = byId('switch-model');
const schedulers = byId('scheduler-panels');
const checklist = byId('checklist');
const prerequisiteFeedback = byId('prerequisite-feedback');
const certificationDialog = byId('certification-dialog');
const configurationForm = byId('room-configuration');
const configuration = mountConfiguration(configurationForm);
const confirmations = new Set();
let resetNotice = '';
let codec = null;
let equipment;
let equipmentAttempt;
let certifiedNodes;

function room() {
  return {
    topology: topology.value,
    registration: registration.value,
    schedulerPanels: schedulers.checked,
    switchModel: switchModel.value,
  };
}

function updateSwitchModels() {
  switchModel.disabled = !topology.value;
  setDropdownOptions(switchModel, topology.value ? supportedSwitches(topology.value) : [], switchModel.value);
}

function currentProgress() {
  return prerequisiteProgress(prerequisites(room()), confirmations);
}

function incompletePrerequisites() {
  const { confirmed, total } = currentProgress();
  const remaining = total - confirmed;
  const missingChoices = [
    !topology.value && 'Select the room topology.',
    !registration.value && 'Select the registration type.',
    !switchModel.value && 'Select the installed Catalyst switch model.',
  ].filter(Boolean);
  if (!remaining && !missingChoices.length) return '';
  const checklistMessage = remaining === 1
    ? 'Confirm the remaining prerequisite before continuing.'
    : (remaining ? 'Confirm the remaining ' + remaining + ' prerequisites before continuing.' : '');
  return [...missingChoices, checklistMessage, 'Incomplete prerequisites can stop installation or prevent the rooms from working together.']
    .filter(Boolean).join(' ');
}

function renderProgress() {
  const { confirmed, total } = currentProgress();
  const failed = equipment?.switch.state === 'failed' ||
    equipment?.nodes.some((check) => check.state !== 'verified');
  const summary = confirmed + ' of ' + total + ' confirmed';
  byId('prerequisite-warning').hidden = Boolean(confirmed === total && topology.value && registration.value && switchModel.value && !failed);
  byId('warning-progress').textContent = failed ? 'Resolve the device checks.' : summary;
  byId('progress').textContent = [summary, failed ? 'Resolve the device checks' : resetNotice].filter(Boolean).join(' · ');
  if (!prerequisiteFeedback.hidden) setStatus(prerequisiteFeedback, 'failed', incompletePrerequisites());
  if (currentPage === 'deployment') renderDeploymentReview();
}

function renderEvidence() {
  const observed = codec;
  const nodes = equipment?.nodes ?? [];
  const inputs = observed?.videoInputs ?? [];
  const wiring = [
    observed?.platform,
    observed?.roomOs,
    inputs.length ? inputs.filter((input) => input === true).length + ' of ' + inputs.length + ' required video inputs connected' : '',
    observed?.peripherals ? observed.peripherals.length + ' connected peripherals reported' : '',
    observed?.avIntegrator === true ? 'AV Integrator license verified' : '',
    observed?.activeCalls != null ? observed.activeCalls + ' active calls at verification' : '',
    ...nodes.map(({ observed: node }, index) => node
      ? 'Node ' + (index + 1) + ' · ' + [node.platform, node.roomOs, peripheralSummary(node)].filter(Boolean).join(' · ') : ''),
  ].filter(Boolean);
  const primaryIssues = observed ? primaryCompatibilityIssues(observed) : [];
  setStatus(byId('wiring-evidence'), primaryIssues.length ? 'failed' : '',
    wiring.length ? [...wiring, ...primaryIssues].join(' · ') : '');
  const switchCheck = equipment?.switch;
  setStatus(byId('switch-provisioning-evidence'), switchCheck?.state ?? '', switchCheck ? switchSummary(switchCheck) : '');
  const accountState = nodes.some((node) => node.state === 'failed') ? 'failed'
    : (nodes.some((node) => node.state === 'unavailable') ? 'unavailable' : (nodes.length ? 'verified' : ''));
  setStatus(byId('node-accounts-evidence'), accountState,
    nodes.map(({ message }, index) => 'Node ' + (index + 1) + ' · ' + message).join(' '));
  renderProgress();
}

function updatePrerequisiteChecks(items) {
  for (const item of items) {
    const checkbox = byId('confirm-' + item.id);
    const reason = prerequisiteDependency(item, items, confirmations, switchModel.value);
    const dependency = byId('dependency-' + item.id);
    checkbox.checked = confirmations.has(item.id);
    checkbox.disabled = Boolean(reason);
    dependency.textContent = reason;
    dependency.hidden = !reason;
  }
}

function renderChecklist() {
  const items = prerequisites(room());
  const rows = items.map((item) => {
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'confirm-' + item.id;
    checkbox.setAttribute('aria-labelledby', 'prerequisite-' + item.id);
    const hasEvidence = ['wiring', 'switch-provisioning', 'node-accounts'].includes(item.id);
    checkbox.setAttribute('aria-describedby', 'detail-' + item.id + ' dependency-' + item.id +
      (hasEvidence ? ' ' + item.id + '-evidence' : ''));
    checkbox.addEventListener('change', () => {
      resetNotice = '';
      if (checkbox.checked) confirmations.add(item.id);
      else {
        confirmations.delete(item.id);
        removeBlockedConfirmations(items, confirmations, switchModel.value);
        invalidateConfiguration();
      }
      updatePrerequisiteChecks(items);
      renderProgress();
    });

    const title = element('strong', 'I certify that ' + item.certification + '.');
    title.id = 'prerequisite-' + item.id;
    const detail = element('span', item.detail, 'detail');
    detail.id = 'detail-' + item.id;
    const dependency = element('span', '', 'check-dependency');
    dependency.id = 'dependency-' + item.id;
    const taskLabel = element('label');
    taskLabel.htmlFor = checkbox.id;
    taskLabel.append(title, detail, dependency);
    const contents = element('div');
    contents.append(taskLabel);
    const row = element('div', undefined, 'check-row');
    row.append(checkbox, contents);
    const listItem = element('li');
    listItem.append(row);
    if (item.links?.length) {
      const links = element('div', undefined, 'check-links');
      links.append(...item.links.map(externalLink));
      contents.append(links);
    }
    if (hasEvidence) {
      const status = element('p', undefined, 'check-evidence');
      status.id = item.id + '-evidence';
      status.setAttribute('role', 'status');
      contents.append(status);
    }
    return listItem;
  });
  checklist.replaceChildren(...rows);
  updatePrerequisiteChecks(items);
  renderEvidence();
}

function renderConfigurationRoom() {
  configuration.setTopology(topology.value === 'three-way');
  byId('configuration-room').textContent = [
    topology.selectedOptions[0].textContent,
    registration.selectedOptions[0].textContent,
    switchModel.value ? switchModel.selectedOptions[0].textContent : '',
  ].filter(Boolean).join(' · ');
}

function appendReviewRows(list, rows) {
  for (const [label, value] of rows) {
    const row = element('div');
    row.append(element('dt', label), element('dd', value));
    list.append(row);
  }
}

function inspectionIssues(observed) {
  return observed ? primaryCompatibilityIssues(observed) : [];
}

function switchSummary(check) {
  return [
    check.hostname,
    check.version ? 'IOS XE ' + check.version : '',
    check.message,
    check.state === 'unavailable' && confirmations.has('switch-provisioning')
      ? 'Using the installer’s switch certification.' : '',
  ].filter(Boolean).join(' · ');
}

function installedBlueprintMacros(observed) {
  if (!observed?.macros) return 'Macro inventory unavailable';
  const names = observed.macros.filter(({ name }) => name.startsWith('DWS_'))
    .map(({ name, active }) => name + (active ? ' (active)' : ''));
  return names.join(', ') || 'None reported';
}

function peripheralSummary(observed) {
  if (!observed?.peripherals) return 'Peripheral inventory unavailable';
  const microphones = observed.peripherals.filter(({ type }) => type === 'AudioMicrophone').length;
  const navigators = observed.peripherals.filter(({ role }) => role === 'Controller' || role === 'Scheduler')
    .map(({ role }) => role);
  return [microphones + (microphones === 1 ? ' microphone' : ' microphones'), ...navigators].join(' · ');
}

function reviewedPlan(primary) {
  if (!equipment || !primary) return null;
  return {
    target: verifiedTarget,
    room: room(),
    settings: equipment.settings,
    primary,
    nodeChecks: equipment.nodes,
    macroFiles: equipment.macroFiles,
  };
}

function renderPlan(primary) {
  const container = byId('deployment-plan');
  container.replaceChildren();
  const reviewed = reviewedPlan(primary);
  if (!reviewed) {
    container.append(element('p', 'Verify equipment to preview the macro and RoomOS changes.'));
    return;
  }

  const plans = roomPlan(reviewed);
  for (const plan of plans) {
    const device = element('details', undefined, 'plan-device');
    device.open = true;
    device.append(element('summary', plan.label + ' · ' + plan.host));
    const changes = element('ul', undefined, 'discovery-list');
    for (const change of plan.changes) changes.append(element('li', change));
    device.append(changes);
    const macros = element('ul', undefined, 'discovery-list');
    for (const { name, role, content } of plan.macros) {
      const row = element('li', name + ' · ' + role);
      if (content) {
        const detail = element('details', undefined, 'macro-preview');
        detail.append(element('summary', 'Preview ' + name), element('pre', content));
        row.append(detail);
      }
      macros.append(row);
    }
    device.append(macros);
    container.append(device);
  }
}

function renderDeploymentReview() {
  const { nodes, automation, microphone, reinforcement } = configuration.values();
  const { confirmed, total } = currentProgress();
  const review = byId('deployment-review');
  const targetReview = byId('primary-connection-target');
  const observed = codec;
  byId('review-connection-status').textContent = codec
    ? 'Primary Codec connected.'
    : 'Reconnect in Configuration to refresh the Primary Codec checks.';
  byId('review-primary').textContent = observed ? 'Review Primary Codec checks' : 'Reconnect Primary Codec';
  targetReview.replaceChildren();
  appendReviewRows(targetReview, [
    ['Hostname or IP address', hostInput.value.trim() || 'Not entered'],
    ['Expected serial', serialInput.value.trim() || 'Not entered'],
  ]);
  if (observed) {
    appendReviewRows(targetReview, [
      ['Platform', observed.platform ?? 'Unavailable'],
      ['RoomOS', observed.roomOs ?? 'Unavailable'],
      ['Active calls at verification', observed.activeCalls ?? 'Unavailable'],
      ['Existing Blueprint macros', installedBlueprintMacros(observed)],
    ]);
  }
  review.replaceChildren();
  appendReviewRows(review, [
    ['Room', topology.selectedOptions[0].textContent + ' · ' + registration.selectedOptions[0].textContent],
    ['Switch', [switchModel.value, equipment && switchSummary(equipment.switch)].filter(Boolean).join(' · ') || 'Not selected'],
    ['Prerequisites', confirmed + ' of ' + total + ' confirmed'],
    ...nodes.map(({ host, alias, model, displays, presenter }, index) => [
      'Node ' + (index + 1),
      host ? [alias, host, model, displays + (displays === '1' ? ' display' : ' displays'),
        presenter === 'None' ? 'No Presenter PTZ' : presenter + ' Presenter PTZ'].filter(Boolean).join(' · ') : 'Not entered',
    ]),
    ['Camera automation', automation],
    ['Presenter audio', microphone + (reinforcement ? ' · Presenter Reinforcement enabled' : '')],
  ]);
  for (const [index, node] of (equipment?.nodes ?? []).entries()) {
    const found = node.observed;
    appendReviewRows(review, [
      ['Node ' + (index + 1) + ' verification', [node.message, found?.platform, found?.roomOs,
        found ? peripheralSummary(found) : '', found?.activeCalls != null ? found.activeCalls + ' active calls' : ''].filter(Boolean).join(' · ')],
      ['Node ' + (index + 1) + ' existing macros', installedBlueprintMacros(found)],
    ]);
  }

  const incomplete = incompletePrerequisites();
  const issues = inspectionIssues(observed);
  const nodeBlockers = equipment?.nodes.flatMap((node, index) =>
    node.state === 'verified' ? [] : ['Node ' + (index + 1) + ' · ' + node.message]) ?? [];
  const switchFailure = equipment?.switch.state === 'failed' ? equipment.switch.message : '';
  byId('review-prerequisites').hidden = !incomplete && !switchFailure && !nodeBlockers.length;
  let message = 'Connect to the Primary Codec in Configuration.';
  let state = '';
  if (incomplete || issues.length) {
    state = 'failed';
    message = incomplete || 'Resolve the failed Primary Codec checks before deployment.';
  } else if (!observed) {
    message = 'Reconnect to the Primary Codec in Configuration before deploying.';
  } else if (!equipment) {
    message = 'Verify the Node Codecs and switch in Configuration before deploying.';
  } else if (nodeBlockers.length || switchFailure) {
    state = 'failed';
    message = [...nodeBlockers, switchFailure].filter(Boolean).join(' ');
  } else if (observed.activeCalls === null) {
    message = 'Active-call state is unavailable. Reconnect to refresh the check.';
  } else if (observed.activeCalls > 0) {
    state = 'failed';
    message = 'Wait for active calls to end before deployment.';
  } else {
    message = 'Review complete. Equipment preview supports read-only equipment checks.';
  }
  setStatus(byId('deployment-status'), state, message);
  renderPlan(observed);
}

for (const button of steps) {
  button.addEventListener('click', () => showPage(button.dataset.step));
}
pages[1].querySelector('[data-next]').addEventListener('click', () => {
  const message = incompletePrerequisites();
  setStatus(prerequisiteFeedback, 'failed', message);
  if (message) {
    prerequisiteFeedback.focus();
  } else {
    certificationDialog.returnValue = '';
    certificationDialog.showModal();
  }
});
certificationDialog.addEventListener('close', () => {
  if (certificationDialog.returnValue === 'certify' && !incompletePrerequisites()) {
    completedPages.add('prerequisites');
    showPage('configuration');
  }
});
for (const [index, page] of pages.entries()) {
  page.querySelector('[data-back]')?.addEventListener('click', () => showPage(pages[index - 1].dataset.page));
}
byId('review-prerequisites').addEventListener('click', () => showPage('prerequisites'));
byId('review-primary').addEventListener('click', () => {
  showPage('configuration');
  byId('codec-heading').focus();
});
configurationForm.addEventListener('input', () => {
  discardEquipmentChecks();
  completedPages.delete('configuration');
  renderSteps();
});
configurationForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (equipmentAttempt) return;
  const message = incompletePrerequisites();
  if (message) {
    showPage('prerequisites');
    setStatus(prerequisiteFeedback, 'failed', message);
    prerequisiteFeedback.focus();
    return;
  }
  if (!codec || inspectionIssues(codec).length || !configuration.validate(verifiedTarget)) return;
  await verifyEquipmentAndReview();
});

function discardEquipmentChecks() {
  if (!equipment && !equipmentAttempt) return;
  equipmentAttempt?.abort();
  equipmentAttempt = undefined;
  equipment = undefined;
  byId('continue-to-review').disabled = false;
  setStatus(byId('equipment-status'), '', '');
  renderEvidence();
}

async function verifyEquipmentAndReview() {
  const settings = configuration.values();
  settings.nodes = settings.nodes.map((node) => ({ ...node, host: normalizeHost(node.host) }));
  const targets = JSON.stringify(settings.nodes.map(({ host, serial }) => [host, normalizeSerial(serial)]));
  if (certifiedNodes && certifiedNodes !== targets) {
    for (const id of ['wiring', 'registration', 'baseline', 'node-accounts']) confirmations.delete(id);
    removeBlockedConfirmations(prerequisites(room()), confirmations, switchModel.value);
    resetNotice = 'Confirm again for the updated Node Codecs';
    certifiedNodes = undefined;
    invalidateConfiguration();
    renderChecklist();
    showPage('prerequisites');
    setStatus(prerequisiteFeedback, 'failed', incompletePrerequisites());
    prerequisiteFeedback.focus();
    return;
  }
  certifiedNodes = targets;
  const controller = new AbortController();
  equipmentAttempt = controller;
  equipment = undefined;
  byId('continue-to-review').disabled = true;
  setStatus(byId('equipment-status'), '', 'Verifying the Node Codecs and switch…');
  try {
    const credentials = configuration.credentials();
    const [nodes, switchCheck] = await Promise.all([
      Promise.all(settings.nodes.map((node) => verifyNodeCodec(connect, node, credentials.nodes, controller.signal))),
      session.readSwitch(credentials.switch, false),
    ]);
    if (equipmentAttempt !== controller) return;
    setStatus(byId('equipment-status'), '', 'Preparing Blueprint macros…');
    const macroFiles = await loadMacros(controller.signal);
    if (equipmentAttempt !== controller) return;
    equipment = { nodes, switch: switchCheck, settings, macroFiles };
    renderEvidence();
    setStatus(byId('equipment-status'), '', 'Equipment checks complete.');
    if (currentPage === 'configuration') {
      completedPages.add('configuration');
      showPage('deployment');
    }
  } catch (error) {
    if (equipmentAttempt === controller) {
      setStatus(byId('equipment-status'), 'failed', (error instanceof Error ? error.message : 'Equipment checks could not finish. Check the Primary connection, then retry.'));
    }
  } finally {
    if (equipmentAttempt === controller) {
      equipmentAttempt = undefined;
      byId('continue-to-review').disabled = false;
    }
  }
}

const codecForm = byId('codec-form');
const hostInput = byId('codec-host');
const serialInput = byId('codec-serial');
const usernameInput = byId('codec-user');
const passwordInput = byId('codec-password');
const connectButton = byId('connect');
const disconnectButton = byId('disconnect');
const codecStatus = byId('codec-status');
let verifiedTarget;
let attempt;
let session;

function renderConnectionControls() {
  const locked = Boolean(attempt || session);
  for (const input of [hostInput, serialInput, usernameInput, passwordInput]) input.disabled = locked;
  connectButton.disabled = locked;
  connectButton.hidden = Boolean(session) && !attempt;
  disconnectButton.hidden = !locked;
  disconnectButton.textContent = attempt ? 'Cancel' : 'Disconnect';
}

function renderCodecHardware(observed) {
  const hardware = byId('codec-hardware');
  hardware.replaceChildren();
  if (!observed) return;
  const inputs = element('ul', undefined, 'discovery-list');
  for (const [index, connected] of (observed.videoInputs ?? []).entries()) {
    const status = connected === null ? 'Unavailable' : (connected ? 'Connected' : 'Disconnected');
    inputs.append(element('li', 'Video input ' + (index + 1) + ' · ' + status));
  }
  if (!inputs.childElementCount) inputs.append(element('li', 'Video input checks unavailable'));
  hardware.append(inputs);

  const peripherals = observed.peripherals;
  if (!peripherals?.length) {
    hardware.append(element('p', peripherals ? 'No attached peripherals reported.' : 'Peripheral inventory unavailable.'));
    return;
  }
  const list = element('ul', undefined, 'discovery-list');
  for (const { type, name, role, serial } of peripherals) {
    const label = name || { AudioMicrophone: 'Microphone', TouchPanel: 'Room Navigator', RoomScheduler: 'Room Navigator' }[type] || type;
    list.append(element('li', [label, role, serial].filter(Boolean).join(' · ')));
  }
  hardware.append(list);
}

function renderCodec() {
  const observed = codec;
  const issues = inspectionIssues(observed);
  const showSettings = Boolean(observed) && !issues.length;
  configurationForm.hidden = !showSettings;
  byId('continue-to-review').hidden = !showSettings;
  setStatus(byId('codec-issues'), 'failed', issues.join(' '));
  const observations = byId('codec-observations');
  const macros = byId('codec-macros');
  byId('codec-details').hidden = !observed;
  observations.replaceChildren();
  macros.replaceChildren();
  if (observed) {
    const rows = [
      ['Identity', 'Expected serial matched'],
      ['Platform', observed.platform],
      ['RoomOS', observed.roomOs],
      ['Active calls', observed.activeCalls],
    ];
    if (['Codec EQ', 'Room Kit EQ'].includes(observed.platform)) {
      rows.push(['AV Integrator license', observed.avIntegrator == null
        ? 'Unavailable · Check on the Primary Codec EQ' : (observed.avIntegrator ? 'Installed' : 'Missing')]);
    }
    for (const [label, value] of rows) {
      const row = element('div');
      const displayValue = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : (value ?? 'Unavailable');
      row.append(element('dt', label), element('dd', displayValue));
      observations.append(row);
    }

    if (!observed.macros?.length) {
      macros.textContent = observed.macros ? 'No macros installed.' : 'Macro inventory unavailable.';
    } else {
      const list = element('ul');
      for (const macro of observed.macros) {
        const state = macro.active === null ? 'status unavailable' : (macro.active ? 'active' : 'inactive');
        list.append(element('li', macro.name + ' · ' + state));
      }
      macros.append(list);
    }
  }
  renderCodecHardware(observed);
  configuration.setPeripherals(observed?.peripherals);
  renderEvidence();
}

function clearConnection(state, message, { keepUsername = false } = {}) {
  attempt?.abort();
  attempt = undefined;
  session?.close();
  session = undefined;
  codec = null;
  configuration.clearCredentials();
  discardEquipmentChecks();
  passwordInput.value = '';
  if (!keepUsername) usernameInput.value = '';
  setStatus(codecStatus, state, message);
  renderConnectionControls();
  renderCodec();
}

function invalidateConfiguration() {
  completedPages.delete('prerequisites');
  completedPages.delete('configuration');
  renderSteps();
}

function resetConfirmations(message = 'Confirm again for the updated room') {
  resetNotice = confirmations.size ? message : '';
  confirmations.clear();
  certifiedNodes = undefined;
  invalidateConfiguration();
}

function syncTarget() {
  if (!verifiedTarget) return;
  let host;
  try {
    host = normalizeHost(hostInput.value);
  } catch {
    host = hostInput.value.trim();
  }
  const serial = normalizeSerial(serialInput.value);
  if (host !== verifiedTarget.host || serial !== verifiedTarget.serial) {
    verifiedTarget = undefined;
    resetConfirmations();
    clearConnection('', '', { keepUsername: true });
    renderChecklist();
  }
}

for (const input of [topology, registration, switchModel, schedulers]) {
  input.addEventListener('change', () => {
    if (input === topology) {
      updateSwitchModels();
      configuration.setTopology(topology.value === 'three-way');
    }
    verifiedTarget = undefined;
    resetConfirmations();
    clearConnection('', '', { keepUsername: true });
    renderChecklist();
  });
}
hostInput.addEventListener('change', syncTarget);
serialInput.addEventListener('change', syncTarget);

byId('certificate').addEventListener('click', () => {
  try {
    const host = normalizeHost(hostInput.value);
    window.open('https://' + host, '_blank', 'noopener,noreferrer');
  } catch (error) {
    setStatus(codecStatus, 'failed', error.message);
  }
});

disconnectButton.addEventListener('click', () => {
  clearConnection('', attempt ? 'Connection cancelled.' : 'Disconnected from the Primary Codec.');
  connectButton.focus();
});

codecForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (attempt || session) return;
  syncTarget();
  let host;
  try {
    host = normalizeHost(hostInput.value);
  } catch (error) {
    setStatus(codecStatus, 'failed', error.message);
    return;
  }
  const expectedSerial = normalizeSerial(serialInput.value);
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  if (!expectedSerial) {
    setStatus(codecStatus, 'failed', 'Enter the expected Primary Codec serial number in Configuration.');
    return;
  }
  if (!username || !password) {
    setStatus(codecStatus, 'failed', 'Enter the administrator username and password.');
    return;
  }

  const controller = new AbortController();
  attempt = controller;
  discardEquipmentChecks();
  renderConnectionControls();
  renderCodec();
  setStatus(codecStatus, '', 'Connecting to the Primary Codec…');

  try {
    const connection = openCodecSession(connect, { host, username, password }, {
      signal: controller.signal,
      onDisconnect: (message) => clearConnection('failed', message),
    });
    passwordInput.value = '';
    const nextSession = await connection;
    if (attempt !== controller) {
      nextSession.close();
      return;
    }
    session = nextSession;
    setStatus(codecStatus, '', 'Checking codec identity…');
    const serial = await session.readIdentity();
    if (attempt !== controller) return;
    if (!serial || normalizeSerial(serial) !== expectedSerial) {
      throw new Error(serial
        ? 'The codec did not match the expected serial number. Check the address and the serial number before reconnecting.'
        : 'Could not read the codec serial number. Check the administrator account and reconnect.');
    }
    verifiedTarget = { host, serial: expectedSerial };
    setStatus(codecStatus, '', 'Checking Primary Codec settings and hardware…');
    const observations = await session.readChecks(topology.value === 'three-way');
    if (attempt !== controller) return;
    codec = observations;
    attempt = undefined;
    setStatus(codecStatus, 'verified', 'Primary Codec connected. Read-only checks complete.');
    renderConnectionControls();
    renderCodec();
  } catch (error) {
    if (attempt === controller) clearConnection('failed', error.message, { keepUsername: true });
  }
});

const localDevelopment = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const loadMacros = localDevelopment ? loadLocalMacros : loadMainMacros;
const hasLocalCodecDetails = localDevelopment && import.meta.env.BLUEPRINT_LOCAL_CODEC_DETAILS;
const resourcesDialog = byId('resources-dialog');
const openResources = () => { if (!resourcesDialog.open) resourcesDialog.showModal(); };
const workflow = mountWorkflow({
  root: byId('installer-workflow'), rail: byId('workflow-steps'), actions: byId('workflow-actions'),
  onInstallationStart: import.meta.env.PROD && import.meta.env.MODE === 'official' ? installerAnalytics({
    appKey: import.meta.env.VITE_APTABASE_APP_KEY,
    installerUrl: import.meta.env.VITE_INSTALLER_URL,
    page: location,
  }) : undefined,
  openResources,
  connect, loadMacros, allowSwitchSave: localDevelopment,
  loadLocalCodecDetails: hasLocalCodecDetails ? async (signal) => {
    try {
      const response = await fetch('/__local/sign-in', { signal });
      if (!response.ok) throw new Error();
      const details = await response.json();
      if (!Array.isArray(details?.targets) ||
          !details.targets.every((target) => typeof target?.host === 'string' && typeof target.serial === 'string') ||
          typeof details.credentials?.username !== 'string' || typeof details.credentials?.password !== 'string') throw new Error();
      return details;
    } catch {
      signal.throwIfAborted();
      throw new Error('Could not load saved codec details. Enter the details manually.');
    }
  } : undefined,
  onExit() {
    showPage('home');
  },
});
function openInstallerView(open) {
  clearConnection('', '');
  for (const page of pages) page.hidden = true;
  byId('home-actions').hidden = true;
  byId('home-step').hidden = true;
  byId('preview-steps').hidden = true;
  open();
}
byId('start-installation').addEventListener('click', () => openInstallerView(workflow.start));
byId('open-resources').addEventListener('click', openResources);

window.addEventListener('pagehide', () => {
  if (workflow.active()) {
    workflow.end({ keepWebex: true });
    showPage('home');
  }
  clearConnection('', '');
});

updateSwitchModels();
configuration.setTopology(false);
renderChecklist();
renderConnectionControls();
const vidcast = document.querySelector('[data-vidcast-embed-url]');
const embedUrl = vidcast.dataset.vidcastEmbedUrl.trim();
if (embedUrl) {
  const player = document.createElement('iframe');
  player.title = byId('vidcast-title').textContent;
  player.allowFullscreen = true;
  player.src = embedUrl;
  byId('vidcast-placeholder').hidden = true;
  vidcast.append(player);
}
mountReadme(byId('readme-content'));
