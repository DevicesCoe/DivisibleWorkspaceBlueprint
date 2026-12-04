import { connect } from 'jsxapi';
import { version as installerVersion } from '../package.json';
import './vendor/magnetic/token-theme-light-variables.css';
import './styles.css';
import { mountConfiguration } from './configuration.js';
import { deployRoom } from './deploy.js';
import { normalizeHost, normalizeSerial, openCodecSession, primaryCompatibilityIssues, verifyNodeCodec } from './device.js';
import {
  baselineEvidence, installationGuide, prerequisiteDependency, prerequisiteProgress, prerequisites,
  removeBlockedConfirmations, supportedSwitches,
} from './prerequisites.js';
import { fetchCatalog, verifyRelease } from './releases.js';
import { loadReadme } from './readme.js';
import { roomPlan } from './plan.js';

const byId = (id) => document.getElementById(id);
const pagesPreview = import.meta.env.MODE === 'pages-preview';
byId('pages-preview-note').hidden = !pagesPreview;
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
  if (deploymentAttempt) return;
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
let previewEquipment;
let previewDeployment;
let equipment;
let equipmentAttempt;
let certifiedNodes;
let deploymentAttempt;
let deployedReview;
let primaryCredentials;
const deployButton = byId('deploy');
const deployDialog = byId('deploy-confirmation');

function room() {
  return {
    topology: topology.value,
    registration: registration.value,
    schedulerPanels: schedulers.checked,
    switchModel: switchModel.value,
    prerequisiteRef: verifiedRelease?.prerequisiteRef,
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
  if (!verifiedRelease) return 'Choose a verified Blueprint release before continuing.';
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
  const failed = blocked || equipment?.switch.state === 'failed' ||
    equipment?.nodes.some((check) => check.state !== 'verified');
  const summary = confirmed + ' of ' + total + ' confirmed';
  byId('prerequisite-warning').hidden = Boolean(verifiedRelease && confirmed === total && switchModel.value && !failed);
  byId('warning-progress').textContent = failed ? 'Resolve the device checks.' : summary;
  byId('progress').textContent = [summary, failed ? 'Resolve the device checks' : resetNotice].filter(Boolean).join(' · ');
  if (!prerequisiteFeedback.hidden) setStatus(prerequisiteFeedback, 'failed', incompletePrerequisites());
  if (currentPage === 'deployment') renderDeploymentReview();
}

function renderEvidence(preview = null) {
  const observed = preview ?? codec;
  const nodes = equipment?.nodes ?? [];
  const evidence = baselineEvidence(observed);
  const message = evidence && preview ? 'Simulated · ' + evidence.text : evidence?.text ?? '';
  const nodeBaseline = nodes.flatMap(({ observed: node }, index) => {
    const result = baselineEvidence(node, 'Node ' + (index + 1));
    return result ? [result] : [];
  });
  const baselineState = [evidence, ...nodeBaseline].some((result) => result?.state === 'failed') ? 'failed'
    : ([evidence, ...nodeBaseline].some((result) => result?.state === 'unavailable') ? 'unavailable' : evidence?.state ?? '');
  setStatus(byId('baseline-evidence'), baselineState, [message, ...nodeBaseline.map(({ text }) => text)].filter(Boolean).join(' '));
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
    wiring.length ? (preview ? 'Simulated · ' : '') + [...wiring, ...primaryIssues].join(' · ') : '');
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
    checkbox.disabled = !verifiedRelease || Boolean(reason);
    dependency.textContent = reason;
    dependency.hidden = !reason;
  }
}

function renderChecklist() {
  const guide = installationGuide(registration.value, verifiedRelease?.prerequisiteRef);
  byId('installation-guide').replaceChildren(externalLink(guide));
  const items = prerequisites(room());
  const rows = items.map((item) => {
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'confirm-' + item.id;
    checkbox.setAttribute('aria-labelledby', 'prerequisite-' + item.id);
    const hasEvidence = ['baseline', 'wiring', 'switch-provisioning', 'node-accounts'].includes(item.id);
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
    if (hasEvidence) {
      const status = element('p', undefined, 'check-evidence');
      status.id = item.id + '-evidence';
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
  if (!equipment || !primary || !verifiedRelease) return null;
  return {
    target: previewCodec ? { host: 'primary.example.test', serial: 'SIM-PRIMARY' } : verifiedTarget,
    room: room(),
    settings: equipment.settings,
    primary,
    nodeChecks: equipment.nodes,
    release: verifiedRelease,
  };
}

function renderPlan(primary) {
  const container = byId('deployment-plan');
  container.replaceChildren();
  const reviewed = reviewedPlan(primary);
  if (!reviewed) {
    container.append(element('p', 'Verify equipment and select a verified release to preview the macro and RoomOS changes.'));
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
  const { nodes, automation, microphone, microphoneSource, ducking } = configuration.values();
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
    ['Presenter audio', microphone + (ducking ? ' · Ducking enabled' : '')],
    ['Release', verifiedRelease?.tag ?? 'Not verified'],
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
  byId('review-prerequisites').hidden = !incomplete && !blocked && !switchFailure && !nodeBlockers.length;
  let message = 'Connect to the Primary Codec in Configuration.';
  let state = '';
  let canDeploy = false;
  if (deploymentAttempt) {
    message = 'Deployment is in progress.';
  } else if (equipment && deployedReview === equipment) {
    message = 'Return to Configuration and verify the equipment again before another attempt.';
  } else if (incomplete || issues.length) {
    state = 'failed';
    message = incomplete || 'Resolve the failed Primary Codec checks before deployment.';
  } else if (!observed) {
    message = 'Reconnect to the Primary Codec in Configuration before deploying.';
  } else if (!equipment) {
    message = 'Verify the Node Codecs and switch in Configuration before deploying.';
  } else if (nodeBlockers.length || switchFailure) {
    state = 'failed';
    message = [...nodeBlockers, switchFailure].filter(Boolean).join(' ');
  } else if (microphoneSource === 'ip') {
    state = 'failed';
    message = 'Discover and select the specific presenter microphone before deploying.';
  } else if (!verifiedRelease) {
    message = 'Choose a verified Blueprint release in Configuration before deploying.';
  } else if (observed.activeCalls === null) {
    message = 'Active-call state is unavailable. Reconnect to refresh the check.';
  } else if (observed.activeCalls > 0) {
    state = 'failed';
    message = 'Wait for active calls to end before deployment.';
  } else if (pagesPreview) {
    message = 'Review complete. This Pages preview supports read-only equipment checks.';
  } else if (previewCodec && previewDeployment) {
    canDeploy = true;
    message = 'Release assets verified. Ready to simulate deployment.';
  } else if (catalog?.fixture) {
    message = 'Sample release verified for preview.';
  } else if (codec && primaryCredentials) {
    canDeploy = true;
    state = 'verified';
    message = 'Reviewed devices and release ready for deployment checks.';
  }
  deployButton.textContent = previewCodec ? 'Simulate deployment' : 'Deploy';
  deployButton.disabled = !canDeploy;
  for (const button of [byId('review-primary'), pages[3].querySelector('[data-back]'), ...steps]) {
    if (deploymentAttempt) button.disabled = true;
    else if (!button.hasAttribute('data-step')) button.disabled = false;
  }
  setStatus(byId('deployment-status'), state, message);
  renderPlan(observed);
}

deployButton.addEventListener('click', () => {
  deployDialog.returnValue = '';
  byId('deploy-confirmation-message').textContent = previewCodec
    ? 'Run through the installation using simulated codec responses.'
    : 'The installer will replace the listed Blueprint macros, apply the reviewed settings and restart the macro runtime on each codec. Keep this page open until verification finishes.';
  deployDialog.showModal();
});

deployDialog.addEventListener('close', async () => {
  if (deployDialog.returnValue !== 'deploy' || deployButton.disabled) return;
  const reviewed = reviewedPlan(codec ?? previewCodec);
  if (!reviewed) return;
  const simulated = Boolean(previewCodec);
  const primarySignIn = primaryCredentials;
  const credentials = configuration.credentials();
  const controller = new AbortController();
  const progress = byId('deployment-events');
  const outcome = byId('deployment-outcome');
  const stages = new Map();
  const switchCertified = confirmations.has('switch-provisioning');
  deploymentAttempt = controller;
  deployedReview = equipment;
  progress.replaceChildren();
  byId('deployment-progress').hidden = false;
  setStatus(outcome, '', 'Rechecking release assets before deployment…');
  renderDeploymentReview();

  function record({ label, stage, detail, state }) {
    const key = label + '\u0000' + stage;
    if (!stages.has(key)) {
      const row = element('li');
      stages.set(key, row);
      progress.append(row);
    }
    setStatus(stages.get(key), state, label + ' · ' + stage + ' · ' + detail);
  }

  async function runDeployment() {
    const entry = catalog.releases.find(({ tag }) => tag === reviewed.release.tag);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    const release = await verifyRelease(catalogUrl, entry, { signal });
    const open = simulated ? previewDeployment(reviewed) : (device, index) => openCodecSession(connect, {
      ...(index ? credentials.nodes : primarySignIn), host: device.host,
    }, { signal: controller.signal, enableDeployment: true });
    return deployRoom({ reviewed, release, credentials, open, switchCertified, signal: controller.signal,
      onProgress: record, ...(simulated ? { wait: async () => {} } : {}) });
  }

  try {
    let result;
    if (simulated || !navigator.locks) result = await runDeployment();
    else {
      result = await navigator.locks.request('blueprint-installation', { ifAvailable: true }, (lock) =>
        lock ? runDeployment() : null);
    }
    if (!result) setStatus(outcome, 'failed', 'A deployment is already running in this browser. Return to Configuration and verify again after it finishes.');
    else if (result.state === 'verified') setStatus(outcome, 'verified', simulated
      ? 'Simulation complete. Split verified on all simulated codecs.'
      : 'Split verified on every codec. Complete the post-install checks before handing over the room.');
    else setStatus(outcome, 'failed', (result.writeAttempted
      ? 'Deployment stopped after a write was attempted. Inspect the stages below and the codec Web UIs.'
      : 'Deployment stopped during preflight. No writes were attempted.') + ' Return to Configuration and verify the equipment again before retrying.');
  } catch {
    setStatus(outcome, 'failed', 'The release could not be reverified. Return to Configuration, verify the selected release and reconnect before trying again.');
  } finally {
    deploymentAttempt = undefined;
    renderSteps();
    if (currentPage === 'deployment') renderDeploymentReview();
  }
});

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
    byId('certification-release').textContent = verifiedRelease.tag;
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
  if (message && (!previewCodec || !verifiedRelease)) {
    showPage('prerequisites');
    setStatus(prerequisiteFeedback, 'failed', message);
    prerequisiteFeedback.focus();
    return;
  }
  if (!(codec || previewCodec) || inspectionIssues(codec ?? previewCodec).length ||
      !configuration.validate(verifiedTarget, Boolean(previewCodec))) return;
  await verifyEquipmentAndReview();
});

function discardEquipmentChecks() {
  if (!equipment && !equipmentAttempt) return;
  equipmentAttempt?.abort();
  equipmentAttempt = undefined;
  equipment = undefined;
  byId('continue-to-review').disabled = false;
  setStatus(byId('equipment-status'), '', '');
  renderEvidence(previewCodec);
}

async function verifyEquipmentAndReview() {
  const settings = configuration.values();
  settings.nodes = settings.nodes.map((node) => ({ ...node, host: normalizeHost(node.host) }));
  if (!previewCodec) {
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
  }
  const controller = new AbortController();
  equipmentAttempt = controller;
  equipment = undefined;
  byId('continue-to-review').disabled = true;
  setStatus(byId('equipment-status'), '', 'Verifying the Node Codecs and switch…');
  try {
    let results;
    if (previewCodec) {
      if (!previewEquipment) throw new Error('Simulation unavailable.');
      results = await previewEquipment(settings.nodes);
    } else {
      const credentials = configuration.credentials();
      const [nodes, switchCheck] = await Promise.all([
        Promise.all(settings.nodes.map((node) => verifyNodeCodec(connect, node, credentials.nodes, controller.signal))),
        session.readSwitch(credentials.switch, codec.httpClientTrust),
      ]);
      results = { nodes, switch: switchCheck };
    }
    if (equipmentAttempt !== controller) return;
    equipment = { ...results, settings };
    renderEvidence(previewCodec);
    setStatus(byId('equipment-status'), '', 'Equipment checks complete.');
    if (currentPage === 'configuration') {
      completedPages.add('configuration');
      showPage('deployment');
    }
  } catch {
    if (equipmentAttempt === controller) {
      setStatus(byId('equipment-status'), 'failed', 'Equipment checks could not finish. Check the Primary connection, then retry.');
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
  connectButton.disabled = locked || !verifiedRelease;
  connectButton.hidden = Boolean(session) && !attempt;
  disconnectButton.hidden = !locked;
  disconnectButton.textContent = attempt ? 'Cancel' : 'Disconnect';
  byId('configuration-release').textContent = verifiedRelease
    ? 'Blueprint release ' + verifiedRelease.tag
    : 'Verify a release in Prerequisites before connecting.';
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
  if (observed) configuration.setPeripherals(observed.peripherals);
  renderEvidence(previewCodec);
}

function clearConnection(state, message, { keepUsername = false } = {}) {
  attempt?.abort();
  attempt = undefined;
  session?.close();
  session = undefined;
  primaryCredentials = undefined;
  codec = null;
  previewCodec = null;
  previewEquipment = undefined;
  previewDeployment = undefined;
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
  if (attempt || session || !verifiedRelease) return;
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
  previewCodec = null;
  previewEquipment = undefined;
  previewDeployment = undefined;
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
    primaryCredentials = { username, password };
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
const exploreOlderReleases = 'explore-older-releases';
const githubReleasesUrl = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/releases';
let catalog;
let releaseCheck;
let verifiedRelease;
let selectedReleaseTag = '';

async function verifySelectedRelease() {
  releaseCheck?.abort();
  const controller = new AbortController();
  releaseCheck = controller;
  verifiedRelease = undefined;
  renderConnectionControls();
  renderChecklist();
  releaseFiles.hidden = true;
  releaseFiles.replaceChildren();

  const selected = catalog.releases.find((release) => release.tag === selectedReleaseTag);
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
    if (releaseCheck === controller) {
      renderConnectionControls();
      renderChecklist();
    }
  }
}

async function initializeReleases() {
  try {
    catalog = await fetchCatalog(catalogUrl, { signal: AbortSignal.timeout(15_000) });
    renderReleaseOptions(catalog.releases);
    if (!catalog.releases.length) {
      setStatus(releaseStatus, '', 'No compatible Blueprint release has been packaged for this build.');
      return;
    }
    await verifySelectedRelease();
  } catch (error) {
    renderReleaseOptions([]);
    setStatus(releaseStatus, 'failed', 'Release catalog unavailable. ' + error.message);
  }
}

function renderReleaseOptions(releases) {
  const options = releases.map(({ tag }, index) => new Option(tag + (index ? '' : ' · Latest'), tag));
  if (!options.length) options.push(new Option('No compatible releases available', ''));
  releaseSelector.replaceChildren(...options, new Option('Explore older releases', exploreOlderReleases));
  selectedReleaseTag = releaseSelector.value;
  byId('release-field').hidden = false;
}

releaseSelector.addEventListener('change', () => {
  if (releaseSelector.value === exploreOlderReleases) {
    releaseSelector.value = selectedReleaseTag;
    window.open(githubReleasesUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  if (!releaseSelector.value || releaseSelector.value === selectedReleaseTag) return;
  selectedReleaseTag = releaseSelector.value;
  verifiedTarget = undefined;
  resetConfirmations('Confirm again for the selected release');
  clearConnection('', '', { keepUsername: true });
  void verifySelectedRelease();
});

window.addEventListener('pagehide', () => {
  deploymentAttempt?.abort();
  clearConnection('', '');
  releaseCheck?.abort();
});

updateSwitchModels();
configuration.setTopology(false);
renderChecklist();
renderConnectionControls();
void initializeReleases();
void loadReadme(byId('readme-content'));

if ((import.meta.env.MODE === 'fixtures' || import.meta.env.MODE === 'local-releases') &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  const localTools = import.meta.glob('../.local/dev-tools.js');
  void localTools['../.local/dev-tools.js']?.().then(({ mountDevTools }) => mountDevTools({
    showPage,
    showCodecPreview(preview, inspectEquipment, simulateDeployment) {
      if (attempt || session || deploymentAttempt) return false;
      if (!preview && codecStatus.dataset.state !== 'simulation') return true;
      const message = preview ? 'Simulated Primary Codec · No device connection' : '';
      discardEquipmentChecks();
      setStatus(codecStatus, preview ? 'simulation' : '', message);
      previewCodec = preview;
      previewEquipment = inspectEquipment;
      previewDeployment = simulateDeployment;
      renderCodec();
      return true;
    },
  }));
}
