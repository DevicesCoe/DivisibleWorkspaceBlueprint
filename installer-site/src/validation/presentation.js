import { progressCardFor, progressCell } from '../deployment-progress.js';
import { phases } from './engine.js';

const states = {
  Passed: 'complete', Failed: 'failed', Unavailable: 'failed',
  Waiting: 'waiting', Checking: 'running', Blocked: 'blocked', Warning: 'warning',
};

function cell(node, status, label = status) {
  progressCell(node, states[status], label);
}

export function validationTable(design, results, phase) {
  const { progressCard, table, rows, switchCell, mark, status, statusTitle, detail, total } =
    progressCardFor('Validation', 'Role', phases, design.rooms.map(r => r.role));
  table.tHead.rows[0].cells[3].setAttribute('aria-label', 'Peripherals including microphones, Touch Panels, schedulers, cameras and speakers');
  const { verified, counts } = results;
  const failures = results.rows.filter(r => ['Failed', 'Unavailable'].includes(r.status));
  let passed = 0;
  rows.forEach(({ row, cells }, index) => {
    const checks = results.rows.filter(r => r.subject === design.rooms[index].role);
    if (checks.every(c => c.status === 'Passed')) passed++;
    if (checks.some(c => ['Failed', 'Unavailable'].includes(c.status))) row.dataset.state = 'failed';
    cells.forEach((node, i) => cell(node, checks[i].status === 'Waiting' && phase === phases[i] ? 'Checking' : checks[i].status));
  });
  const sw = results.rows.at(-1);
  cell(switchCell, sw.status, sw.status === 'Passed' ? 'Registered' : sw.status);
  phases.forEach((name, i) => {
    const checks = results.rows.filter(r => r.phase === name);
    const state = phase === name ? 'running' : checks.every(r => r.status === 'Passed') ? 'complete'
      : checks.some(r => ['Failed', 'Unavailable'].includes(r.status)) ? 'failed' : 'waiting';
    mark(i, state);
  });
  mark(phases.length, verified ? 'complete' : 'waiting');
  status.dataset.state = phase ? 'running' : verified ? 'complete' : counts.warnings && !failures.length ? 'warning' : 'failed';
  statusTitle.textContent = phase ? 'Checking ' + phase.toLowerCase() + (phase === 'Codec' ? 's' : '')
    : verified ? 'Validation complete'
    : failures.length === 1 ? 'Validation failed on ' + failures[0].subject : 'Validation incomplete';
  detail.textContent = phase ? 'Checking all codecs.'
    : [...new Set([...failures, ...(counts.warnings ? [sw] : [])].map(r => r.observed))].join('\n') || 'Every codec passed automated validation.';
  if (!phase && design.rooms.some(room => room.previewUnknown)) {
    detail.textContent += ' Confirm locally that no workspace is previewing content.';
  }
  total.textContent = passed + ' of ' + rows.length + ' codecs verified';
  return progressCard;
}
