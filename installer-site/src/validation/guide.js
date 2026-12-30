import { markUnavailable, summary } from './engine.js';
import { validationTable } from './presentation.js';
import { reportLabels } from './fields.js';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export const deploymentSummaryTitle = 'Deployment Summary';

export function mountGuide(root, { run, access, exit, actions, onView, onValidated, confirmAction,
  overview: showOverview = false, simulation }) {
  const { design } = run;
  let busy = false, ended = false, exported = false;
  let report = false;
  let notice = '', fields = {}, phase;
  const controller = new AbortController();
  root.classList.add('validation-guide');
  const navigation = element('div', null, 'summary-actions');

  function close() {
    ended = true;
    root.inert = actions.inert = false;
    controller.abort();
    access.clear();
    fields = {};
    actions.replaceChildren();
    root.replaceChildren();
  }

  async function perform(operation) {
    if (busy || ended) return;
    busy = true;
    notice = '';
    root.setAttribute('aria-busy', 'true');
    root.inert = actions.inert = true;
    try { await operation(); }
    catch { notice = 'The operation could not be completed. Check access and try again.'; }
    finally {
      busy = false;
      root.inert = actions.inert = false;
      root.removeAttribute('aria-busy');
      if (!ended) render();
    }
  }

  function button(label, action, primary = false, disabled = false) {
    const node = element('button', label, primary ? 'primary' : '');
    node.type = 'button';
    node.disabled = busy || disabled;
    node.onclick = () => void perform(action);
    return node;
  }
  function field(parent, text, type = 'text') {
    const label = element('label', text);
    const input = element(type === 'textarea' ? 'textarea' : 'input');
    if (type === 'textarea') input.rows = 4;
    else input.type = type;
    label.append(input);
    parent.append(label);
    return input;
  }

  function expire() {
    if (ended || report) return;
    controller.abort();
    access.clear();
    markUnavailable(run, 'Webex access expired. The checks could not be completed.');
    if (!busy) render();
  }

  async function read() {
    const { signal } = controller;
    if (report || signal.aborted) return;
    run.results = {};
    run.sampled = null;
    try {
      const results = await access.sample(signal, (name, readings) => {
        if (signal.aborted) return;
        phase = name;
        run.results = readings;
        render();
      });
      if (signal.aborted) return;
      run.results = results;
      run.sampled = Date.now();
    } catch {
      if (signal.aborted) return;
      markUnavailable(run, 'Readings unavailable. Check the Codec connections and access.');
    } finally { phase = undefined; }
    if (onValidated && summary(run).verified) onValidated();
  }

  function openSummary() {
    if (!summary(run).verified) return;
    report = true;
    access.clear();
  }

  function finishButton() {
    const node = element('button', 'Finish', 'primary');
    node.type = 'button';
    node.setAttribute('aria-haspopup', 'dialog');
    node.onclick = () => confirmAction('Confirm Action', [], () => exit(true), {
      confirmLabel: 'Finish',
      acknowledgment: exported ? undefined : 'I do not wish to export the summary',
      content: element('p', (exported ? '' : 'You haven’t exported the current summary. ') + 'Finish this installation?'),
    });
    return node;
  }

  function overview(noticeElement) {
    const form = element('div', null, 'validation-fields');
    const options = element('section', null, 'validation-report-fields');
    options.append(element('h2', 'Optional report fields'),
      element('p', 'Optional fields appear in the PDF only.'), form);
    const exportRow = element('div', null, 'validation-row');
    root.append(options, exportRow);

    function reportField(key, label, type = 'text') {
      const input = field(form, label, type);
      input.value = fields[key] ?? '';
      input.oninput = () => {
        fields[key] = input.value;
        exported = false;
        notice = '';
        noticeElement.remove();
      };
    }
    reportLabels.forEach((label, index) => reportField(index, label));
    reportField('notes', 'Installation notes', 'textarea');

    exportRow.append(button('Export PDF', async () => {
      exported = false;
      try {
        if (simulation?.exportFailed()) throw new Error();
        const { validationPdf } = await import('./report.js');
        if (ended) return;
        const blob = await validationPdf(run, fields);
        if (ended) return;
        const link = element('a');
        link.href = URL.createObjectURL(blob);
        link.download = (design.simulated ? 'Simulated-' : '') + 'Post-Deployment-Validation.pdf';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        exported = true;
      } catch { notice = 'PDF generation failed. Results are still available. Retry export.'; }
    }));
    navigation.append(finishButton());
  }

  function render() {
    root.replaceChildren();
    actions.replaceChildren();
    navigation.replaceChildren();
    onView({ summaryCurrent: report, complete: report });
    simulation?.render(!report, operation => perform(async () => {
      operation();
      await read();
    }), busy);
    const status = element('div');
    status.setAttribute('role', 'status');
    const message = element('p', notice);
    if (notice) status.append(message);
    if (report) {
      overview(message);
    } else {
      const results = summary(run);
      root.append(validationTable(design, results, phase));
      if (!busy && !results.verified && !controller.signal.aborted) {
        navigation.append(button('Check Again', read));
      }
      navigation.append(button(deploymentSummaryTitle, openSummary, true, !results.verified));
    }
    root.append(status);
    actions.append(navigation);
  }

  void perform(async () => {
    await read();
    if (showOverview && !ended) openSummary();
  });
  return { close, expire };
}
