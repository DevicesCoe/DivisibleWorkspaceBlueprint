const phases = [
  ['preflight', 'Preflight'],
  ['staging', 'Staging'],
  ['startup', 'Startup'],
];

const statusText = {
  preflight: { running: 'Checking', complete: 'Passed' },
  staging: { running: 'Saving', complete: 'Staged' },
  startup: { running: 'Verifying', verified: 'Verified' },
};

const phaseIndicators = {
  waiting: ['·', 'Waiting'],
  running: ['●', 'In progress'],
  complete: ['✓', 'Completed'],
  failed: ['!', 'Failed'],
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function heading(text, id) {
  const title = element('h2', text);
  title.id = id;
  return title;
}

const symbols = { blocked: '–', complete: '✓', failed: '!', running: '●', verified: '✓', waiting: '·', warning: '!' };

export function progressCell(node, state, label) {
  const marker = element('span', symbols[state]);
  marker.setAttribute('aria-hidden', 'true');
  node.dataset.state = state;
  node.replaceChildren(marker, document.createTextNode(label));
}

export function progressCardFor(name, firstColumn, columns, labels) {
  const progressCard = element('section', '', 'deployment-progress');
  progressCard.setAttribute('aria-label', name + ' progress');
  const progress = element('ol', '', 'deployment-phases');
  progress.setAttribute('aria-label', name + ' phases');
  const markers = [...columns, 'Complete'].map((label) => {
    const step = element('li');
    const caption = element('span', '', 'deployment-phase-label');
    const indicator = element('span', '', 'deployment-phase-indicator');
    indicator.setAttribute('role', 'img');
    caption.append(indicator, document.createTextNode(label));
    step.append(caption);
    progress.append(step);
    return { step, indicator };
  });

  const status = element('div', '', 'deployment-status');
  const statusTitle = element('h2');
  const detail = element('p');
  const total = element('strong', '', 'deployment-count');
  const message = element('div');
  message.setAttribute('role', 'status');
  message.append(statusTitle, detail);
  status.append(message, total);

  const table = element('table', '', 'deployment-codecs');
  table.setAttribute('aria-label', 'Codec ' + name.toLowerCase() + ' progress');
  const headers = table.createTHead().insertRow();
  for (const label of [firstColumn, ...columns]) {
    const cell = element('th', label);
    cell.scope = 'col';
    headers.append(cell);
  }
  const body = table.createTBody();
  const rows = labels.map((label) => {
    const row = body.insertRow();
    const cell = element('th', label);
    cell.scope = 'row';
    row.append(cell);
    return { row, cells: columns.map(() => row.insertCell()) };
  });

  const footer = table.createTFoot().insertRow();
  const switchLabel = element('th', 'Switch');
  switchLabel.scope = 'row';
  footer.append(switchLabel);
  const switchCell = footer.insertCell();
  switchCell.colSpan = columns.length;

  function mark(index, state) {
    const { step, indicator } = markers[index];
    step.dataset.state = state;
    const [symbol, label] = phaseIndicators[state];
    indicator.textContent = symbol;
    indicator.setAttribute('aria-label', label);
  }
  progressCard.append(table, progress, status);
  return { progressCard, table, rows, switchCell, markers, mark, status, statusTitle, detail, total };
}

export function renderDeploymentProgress(panel, deployment, labels) {
  const { progressCard, rows, switchCell, markers, mark, status, statusTitle, detail, total } =
    progressCardFor('Deployment', 'Role', phases.map(([, name]) => name), labels);
  const evidence = element('section', '', 'deployment-evidence');
  const evidenceTitle = heading('', 'deployment-log-heading');
  evidence.setAttribute('aria-labelledby', evidenceTitle.id);
  const evidenceList = element('ul');
  evidence.append(evidenceTitle, evidenceList);
  const warning = element('p', '', 'deployment-warning');
  warning.setAttribute('role', 'status');
  panel.append(progressCard, evidence, warning);

  function update() {
    const { current, events, state } = deployment;
    const ready = state === 'ready';
    const finished = state === 'verified';
    const failed = state === 'failed' || current?.state === 'failed';
    const currentPhase = ready ? -1 : finished ? phases.length : phases.findIndex(([key]) => key === current?.phase);
    markers.forEach(({ step }, index) => {
      if (index === currentPhase) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      const phaseState = index < currentPhase || finished ? 'complete'
        : index === currentPhase ? (failed ? 'failed' : 'running') : 'waiting';
      mark(index, phaseState);
    });
    status.dataset.state = ready ? 'ready' : failed ? 'failed' : finished ? 'complete' : 'running';
    const verbs = { preflight: 'Checking', staging: 'Staging', startup: 'Verifying' };
    const subject = current?.subject === 'switch' ? current.label : labels[current?.index ?? 0];
    statusTitle.textContent = ready ? 'Ready to deploy' : failed ? 'Deployment stopped on ' + subject
      : finished ? 'Deployment complete' : (verbs[current?.phase] ?? 'Checking') + ' ' + subject;
    detail.textContent = ready ? 'Select Begin Deployment to check and configure the codecs.'
      : finished ? 'Every codec passed startup verification.'
        : [current?.filename, current?.detail].filter(Boolean).join(' · ');

    let verified = 0;
    rows.forEach(({ row, cells }, index) => {
      row.dataset.state = index === current?.index && !finished ? status.dataset.state : '';
      cells.forEach((cell, column) => {
        const [phase] = phases[column];
        const event = events?.get(index + ':' + phase);
        const stageState = event?.state ?? (failed ? 'blocked' : 'waiting');
        const label = { blocked: 'Blocked', failed: 'Failed', waiting: 'Waiting' }[stageState] ?? statusText[phase][stageState];
        if (stageState === 'verified') verified++;
        progressCell(cell, stageState, label);
      });
    });
    const sw = deployment.switchEvent;
    const switchState = sw?.state ?? (failed ? 'blocked' : 'waiting');
    const switchLabel = {
      waiting: 'Waiting', blocked: 'Blocked', failed: 'Failed', warning: 'Warning',
      running: sw?.phase === 'preflight' ? 'Saving' : 'Checking', saved: 'Saved', registered: 'Registered',
    }[switchState];
    const complete = switchState === 'saved' || switchState === 'registered';
    progressCell(switchCell, complete ? 'complete' : switchState, switchLabel);
    switchCell.parentElement.dataset.state = current?.subject === 'switch' && !finished ? status.dataset.state : '';
    total.textContent = `${verified} of ${labels.length} codecs verified`;

    evidence.hidden = finished || !current?.evidence;
    if (!evidence.hidden) {
      evidenceTitle.textContent = 'Startup evidence · ' + labels[current.index];
      evidenceList.replaceChildren(...current.evidence.map(({ message: line, verified: found }) => {
        const row = element('li');
        const code = element('code', line);
        const label = element('span', found ? 'Verified' : failed ? 'Missing' : 'Waiting');
        row.dataset.state = found ? 'verified' : failed ? 'failed' : 'waiting';
        row.append(code, label);
        return row;
      }));
    }
    warning.hidden = !deployment.warning;
    warning.textContent = deployment.warning ?? '';
  }

  update();
  return update;
}
