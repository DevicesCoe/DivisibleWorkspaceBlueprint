export const phases = ['Codec', 'Macros', 'Peripherals'];

export function createValidation(design) {
  const ids = design.rooms.flatMap(r => r.devices.map(d => d.id));
  const invalidInventory = new Set(ids).size !== ids.length || ids.some(id => !id) ||
    design.rooms.some(r => r.devices.filter(d => d.type === 'Controller' && d.attachment !== 'Retained').length !== 1 ||
      !r.devices.some(d => d.type === 'Microphone'));
  if (![2, 3].includes(design.rooms.length) || invalidInventory ||
      new Set(design.rooms.map(room => room.serial)).size !== design.rooms.length ||
      design.rooms.some((r, i) => !r.serial || r.role !== (i ? 'Node ' + i : 'Primary') || !r.started)) {
    throw new Error('Review the Split Inventory and startup evidence for each role.');
  }
  return { design, created: Date.now(), results: {}, sampled: null };
}

export function markUnavailable(run, message) {
  run.sampled = null;
  const result = { status: 'Unavailable', observed: message };
  run.results = { Switch: result };
  for (const { role } of run.design.rooms) {
    run.results[role] = Object.fromEntries(phases.map(name => [name, result]));
  }
}

export function peripheralResult(room, inventory, cameras) {
  if (!inventory || !cameras || !room.cameras?.length) {
    return { status: 'Unavailable', observed: 'Peripheral readings unavailable on ' + room.role + '.' };
  }
  const problems = [];
  for (const device of room.devices) {
    const matches = inventory.filter(d => d.id === device.id);
    if (matches.length === 1 && matches[0].connected && matches[0].type === device.type) continue;
    const name = ['Controller', 'Scheduler'].includes(device.type)
      ? 'Cisco Room Navigator ' + (device.serial || device.id) + ' in ' + device.type
      : (device.name || device.type) + ' ' + device.id;
    problems.push(name + ' not detected on ' + room.role + '.');
  }
  for (const camera of room.cameras) {
    if (cameras.some(c => c.serial === camera.serial && c.name === camera.name && (!camera.model || c.model === camera.model))) continue;
    const type = camera.name === 'Camera' ? camera.model : camera.name;
    problems.push('Camera ' + (type ? type + ' ' : '') + camera.serial + ' not detected on ' + room.role + '.');
  }
  if (inventory.length > room.devices.length || cameras.length > room.cameras.length) {
    problems.push('Unexpected peripherals detected on ' + room.role + '.');
  }
  return problems.length ? { status: 'Failed', observed: problems.join(' ') }
    : { status: 'Passed', observed: 'All recorded peripherals detected.' };
}

// The table, summary and PDF require every check, including the Switch, to pass.
export function summary(run) {
  const { design, results } = run;
  const rows = design.rooms.flatMap(({ role }) => phases.map(phase => ({
    subject: role, phase, status: 'Waiting', ...results[role]?.[phase],
  })));
  rows.push({ subject: 'Switch', phase: 'Switch', status: 'Waiting', ...results.Switch });
  const counts = { passed: 0, failed: 0, outstanding: 0, warnings: 0 };
  for (const { status } of rows) {
    if (status === 'Passed') counts.passed++;
    else if (status === 'Warning') counts.warnings++;
    else if (status === 'Failed') counts.failed++;
    else counts.outstanding++;
  }
  const verified = run.sampled != null && counts.passed === rows.length;
  return { rows, counts, verified, outcome: verified ? 'Automated checks passed' : 'Validation Incomplete' };
}
