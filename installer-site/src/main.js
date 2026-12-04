import { connect } from 'jsxapi';
import { version as installerVersion } from '../package.json';
import './vendor/magnetic/token-theme-light-variables.css';
import './styles.css';
import { mountConfiguration } from './configuration.js';
import { normalizeHost, normalizeSerial, openCodecSession, primaryCompatibilityIssues } from './device.js';
import {
  baselineEvidence, installationGuide, prerequisiteDependency, prerequisiteProgress, prerequisites,
  removeBlockedConfirmations, supportedSwitches,
} from './prerequisites.js';
import { fetchCatalog, verifyRelease } from './releases.js';
import { loadReadme } from './readme.js';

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
  const index = pages.findIndex((page) => page.dataset.page === name);
  if (index < 0) return;
  currentPage = name;
  for (const [position, page] of pages.entries()) {
    page.hidden = position !== index;
  }
  byId('home-actions').hidden = name !== 'home';
  renderSteps();
  if (name === 'configuration') renderConfigurationRoom();
  if (name === 'deployment') renderDeploymentReview();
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
let previewCodec = null;

function room() {
  return {
    topology: topology.value,
    registration: registration.value,
    schedulerPanels: schedulers.checked,
    switchModel: switchModel.value,
  };
}

function updateSwitchModels() {
  const selected = switchModel.value;
  switchModel.replaceChildren(
    new Option('Select the switch model', ''),
    ...supportedSwitches(topology.value).map(([value, label]) => new Option(label, value)),
  );
  if (supportedSwitches(topology.value).some(([value]) => value === selected)) switchModel.value = selected;
}

function currentProgress() {
  return prerequisiteProgress(prerequisites(room()), confirmations, codec);
}

function incompletePrerequisites() {
  const { confirmed, total } = currentProgress();
  const remaining = total - confirmed;
  if (!remaining && switchModel.value) return '';
  const checklistMessage = remaining === 1
    ? 'Confirm the remaining prerequisite before continuing. '
    : (remaining ? 'Confirm the remaining ' + remaining + ' prerequisites before continuing. ' : '');
  const modelMessage = switchModel.value ? '' : 'Select the installed Catalyst switch model. ';
  return modelMessage + checklistMessage + 'Incomplete prerequisites can stop installation or prevent the rooms from working together.';
}

function renderProgress() {
  const { confirmed, total, blocked } = currentProgress();
  const summary = confirmed + ' of ' + total + ' confirmed';
  byId('prerequisite-warning').hidden = confirmed === total && Boolean(switchModel.value) && !blocked;
  byId('warning-progress').textContent = blocked ? 'Resolve the failed Primary Codec check.' : summary;
  byId('progress').textContent = [summary, blocked ? 'Resolve the failed check' : resetNotice].filter(Boolean).join(' · ');
  if (!prerequisiteFeedback.hidden) setStatus(prerequisiteFeedback, 'failed', incompletePrerequisites());
  if (currentPage === 'deployment') renderDeploymentReview();
}

function renderEvidence(preview = null) {
  const evidence = baselineEvidence(preview ?? codec);
  const message = evidence && preview ? 'Simulated · ' + evidence.text : evidence?.text ?? '';
  setStatus(byId('baseline-evidence'), evidence?.state ?? '', message);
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
  byId('installation-guide').replaceChildren(externalLink(installationGuide(registration.value)));
  const items = prerequisites(room());
  const rows = items.map((item) => {
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'confirm-' + item.id;
    checkbox.setAttribute('aria-labelledby', 'prerequisite-' + item.id);
    checkbox.setAttribute('aria-describedby', 'detail-' + item.id + ' dependency-' + item.id +
      (item.evidence ? ' baseline-evidence' : ''));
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
    const contents = element('span');
    contents.append(title, detail, dependency);
    const row = element('label', undefined, 'check-row');
    row.append(checkbox, contents);
    const listItem = element('li');
    listItem.append(row);
    if (item.links?.length) {
      const links = element('div', undefined, 'check-links');
      links.append(...item.links.map(externalLink));
      listItem.append(links);
    }
    if (item.evidence) {
      const status = element('p', undefined, 'check-evidence');
      status.id = 'baseline-evidence';
      status.setAttribute('role', 'status');
      listItem.append(status);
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
  if (!observed) return [];
  const issues = primaryCompatibilityIssues(observed);
  const baseline = baselineEvidence(observed);
  if (baseline.state === 'failed') issues.push(baseline.text);
  return issues;
}

function renderDeploymentReview() {
  const { nodes, automation, microphone, ducking } = configuration.values();
  const { confirmed, total, blocked } = currentProgress();
  const review = byId('deployment-review');
  const targetReview = byId('primary-connection-target');
  const observed = codec ?? previewCodec;
  byId('review-connection-status').textContent = codec
    ? 'Primary Codec connected.'
    : (previewCodec ? 'Simulated Primary Codec checks.' : 'Reconnect in Configuration to refresh the Primary Codec checks.');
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
    ]);
  }
  review.replaceChildren();
  appendReviewRows(review, [
    ['Room', topology.selectedOptions[0].textContent + ' · ' + registration.selectedOptions[0].textContent],
    ['Switch', switchModel.value || 'Not selected'],
    ['Prerequisites', confirmed + ' of ' + total + ' confirmed'],
    ...nodes.map(({ host, alias, model, displays, presenter }, index) => [
      'Node ' + (index + 1),
      host ? [alias, host, model, displays + (displays === '1' ? ' display' : ' displays'),
        presenter === 'None' ? 'No Presenter PTZ' : presenter + ' Presenter PTZ'].filter(Boolean).join(' · ') : 'Not entered',
    ]),
    ['Camera automation', automation],
    ['Presenter audio', microphone + (ducking ? ' · Ducking enabled' : '')],
    ['Release', verifiedRelease?.tag ?? 'Not verified'],
  ]);

  const incomplete = incompletePrerequisites();
  const issues = inspectionIssues(observed);
  byId('review-prerequisites').hidden = !incomplete && !blocked;
  let message = 'Connect to the Primary Codec in Configuration.';
  let state = '';
  if (incomplete || issues.length) {
    state = 'failed';
    message = incomplete || 'Resolve the failed Primary Codec checks before deployment.';
  } else if (!observed) {
    message = 'Reconnect to the Primary Codec in Configuration before deploying.';
  } else if (!verifiedRelease) {
    message = 'Choose a verified Blueprint release in Configuration before deploying.';
  } else if (codec?.activeCalls === null) {
    message = 'Active-call state is unavailable. Reconnect to refresh the check.';
  } else if (codec?.activeCalls > 0) {
    state = 'failed';
    message = 'Wait for active calls to end before deployment.';
  } else if (catalog?.fixture) {
    message = 'Sample release verified for preview.';
  } else if (codec) {
    state = 'verified';
    message = 'Primary Codec connected and release assets verified.';
  }
  setStatus(byId('deployment-status'), state, message);
}

for (const button of steps) {
  button.addEventListener('click', () => showPage(button.dataset.step));
}
byId('start-installation').addEventListener('click', () => {
  completedPages.add('home');
  showPage('prerequisites');
});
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
  completedPages.delete('configuration');
  renderSteps();
});
configurationForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const message = incompletePrerequisites();
  if (message) {
    showPage('prerequisites');
    setStatus(prerequisiteFeedback, 'failed', message);
    prerequisiteFeedback.focus();
  } else if ((codec || previewCodec) && !inspectionIssues(codec ?? previewCodec).length &&
             configuration.validate(codec ? verifiedTarget?.host : '')) {
    completedPages.add('configuration');
    showPage('deployment');
  }
});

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
  const observed = codec ?? previewCodec;
  const issues = inspectionIssues(observed);
  const showSettings = Boolean(observed) && !issues.length;
  byId('configuration-settings').hidden = !showSettings;
  byId('continue-to-review').hidden = !showSettings;
  setStatus(byId('codec-issues'), 'failed', issues.join(' '));
  const observations = byId('codec-observations');
  const macros = byId('codec-macros');
  byId('codec-details').hidden = !observed;
  observations.replaceChildren();
  macros.replaceChildren();
  if (observed) {
    const rows = [
      ['Identity', previewCodec ? 'Simulated serial match' : 'Expected serial matched'],
      ['Platform', observed.platform],
      ['RoomOS', observed.roomOs],
      ['Active calls', observed.activeCalls],
      ['Macro mode', observed.macroMode],
      ['HTTPClient mode', observed.httpClientMode],
      ['HTTPClient permits untrusted certificates', observed.httpClientTrust],
      ['Camera configuration', observed.cameraMode],
    ];
    if (['Codec EQ', 'Room Kit EQ'].includes(observed.platform)) {
      rows.push(['AV Integrator license', 'Confirm on the Primary Codec EQ']);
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
  if (observed) configuration.setPeripherals(observed.peripherals);
  renderEvidence(previewCodec);
}

function clearConnection(state, message, { keepUsername = false } = {}) {
  attempt?.abort();
  attempt = undefined;
  session?.close();
  session = undefined;
  codec = null;
  previewCodec = null;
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

function resetConfirmations() {
  resetNotice = confirmations.size ? 'Confirm again for the updated room' : '';
  confirmations.clear();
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
  if (!expectedSerial) {
    setStatus(codecStatus, 'failed', 'Enter the expected Primary Codec serial number in Configuration.');
    return;
  }
  if (!username || !passwordInput.value) {
    setStatus(codecStatus, 'failed', 'Enter the administrator username and password.');
    return;
  }

  const controller = new AbortController();
  attempt = controller;
  previewCodec = null;
  renderConnectionControls();
  renderCodec();
  setStatus(codecStatus, '', 'Connecting to the Primary Codec…');

  try {
    const connection = openCodecSession(connect, { host, username, password: passwordInput.value }, {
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

const releaseSelector = byId('release');
const releaseStatus = byId('release-status');
const releaseFiles = byId('release-files');
const catalogUrl = new URL('releases/catalog.json', document.baseURI);
let catalog;
let releaseCheck;
let verifiedRelease;

async function verifySelectedRelease() {
  releaseCheck?.abort();
  const controller = new AbortController();
  releaseCheck = controller;
  verifiedRelease = undefined;
  if (currentPage === 'deployment') renderDeploymentReview();
  releaseFiles.hidden = true;
  releaseFiles.replaceChildren();

  const selected = catalog.releases.find((release) => release.tag === releaseSelector.value);
  if (!selected) {
    setStatus(releaseStatus, 'failed', 'Select a compatible Blueprint release.');
    return;
  }
  setStatus(releaseStatus, '', 'Verifying assets for ' + selected.tag + '…');

  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    const verified = await verifyRelease(catalogUrl, selected, { signal });
    if (releaseCheck !== controller) return;
    verifiedRelease = verified;
    const message = catalog.fixture
      ? 'Sample ' + verified.tag + ' verified. Sample releases are for preview.'
      : 'All release assets verified for ' + verified.tag + '.';
    setStatus(releaseStatus, 'verified', message);
    for (const file of verified.files) {
      const codecRole = file.scope === 'primary' ? 'Primary Codec' : 'Node Codec';
      releaseFiles.append(element('li', file.name + ' · ' + codecRole));
    }
    releaseFiles.hidden = false;
  } catch (error) {
    if (releaseCheck === controller) setStatus(releaseStatus, 'failed', 'Release unavailable. ' + error.message);
  } finally {
    if (releaseCheck === controller && currentPage === 'deployment') renderDeploymentReview();
  }
}

async function initializeReleases() {
  try {
    catalog = await fetchCatalog(catalogUrl, { signal: AbortSignal.timeout(15_000) });
    if (!catalog.releases.length) {
      setStatus(releaseStatus, '', 'No compatible Blueprint release has been packaged for this build.');
      return;
    }
    for (const [index, release] of catalog.releases.entries()) {
      const option = element('option', release.tag + (index === 0 ? ' · Latest' : ''));
      option.value = release.tag;
      releaseSelector.append(option);
    }
    byId('release-field').hidden = false;
    releaseSelector.addEventListener('change', verifySelectedRelease);
    await verifySelectedRelease();
  } catch (error) {
    setStatus(releaseStatus, 'failed', 'Release catalog unavailable. ' + error.message);
  }
}

window.addEventListener('pagehide', () => {
  clearConnection('', '');
  releaseCheck?.abort();
});

updateSwitchModels();
configuration.setTopology(false);
renderChecklist();
renderConnectionControls();
void initializeReleases();
void loadReadme(byId('readme-content'));

if (import.meta.env.MODE === 'fixtures' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  const localTools = import.meta.glob('../.local/dev-tools.js');
  void localTools['../.local/dev-tools.js']?.().then(({ mountDevTools }) => mountDevTools({
    showPage,
    showCodecPreview(preview) {
      if (attempt || session) return false;
      if (!preview && codecStatus.dataset.state !== 'simulation') return true;
      const message = preview ? 'Simulated Primary Codec · No device connection' : '';
      setStatus(codecStatus, preview ? 'simulation' : '', message);
      previewCodec = preview;
      renderCodec();
      return true;
    },
  }));
}
