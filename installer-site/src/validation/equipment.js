export const outputs = ['Quad Camera', 'Ceiling Speaker Pro', 'Analog', 'USB', 'Quad Camera + Ceiling Speaker Pro'];

export function isSpeaker({ type, name }) {
  return ['AudioLoudspeaker', 'AudioSpeaker'].includes(type) ||
    ((type === 'Other' || type === 'AudioAmplifier') && /\bCeiling Speaker Pro\b/i.test(name ?? ''));
}

export function navigatorChoices(inventory, teams, index) {
  const controllers = inventory.filter(p => p.type === 'TouchPanel' && p.role === 'Controller');
  const schedulers = inventory.filter(p => p.type === 'RoomScheduler' ||
    (p.type === 'TouchPanel' && ['Scheduler', 'RoomScheduler'].includes(p.role)));
  const attachments = teams ? ['None', 'Standalone'] :
    schedulers.length ? [...(index ? ['Movable'] : []), 'Direct', 'LAN'] : ['None'];
  return { controllers, schedulers, attachments };
}

export function peripheralIdentityIssues(inventories) {
  const issues = [];
  const ids = new Set();
  inventories.forEach((inventory, index) => {
    if (!inventory) return;
    const role = index ? 'Node ' + index : 'Primary';
    const { controllers, schedulers } = navigatorChoices(inventory, false, index);
    const microphones = inventory.filter(p => p.type === 'AudioMicrophone');
    for (const item of [...controllers, ...schedulers, ...microphones]) {
      const id = item.type === 'AudioMicrophone' ? item.serial : item.id;
      const key = id?.trim().toUpperCase();
      if (!key || ids.has(key)) issues.push(role + ' has a missing or duplicate peripheral identity.');
      ids.add(key);
    }
  });
  return issues;
}

export function equipmentIssues(inventories, equipment, teams) {
  const issues = peripheralIdentityIssues(inventories);
  inventories.forEach((inventory, i) => {
    if (!inventory) return;
    const role = i ? 'Node ' + i : 'Primary';
    const choice = equipment[i] || {};
    const { controllers, schedulers, attachments } = navigatorChoices(inventory, teams, i);
    if (!controllers.some(p => p.id === choice.controllerId)) issues.push('Select a Controller for ' + role + '.');
    if (!attachments.includes(choice.scheduler) || (choice.scheduler === 'Movable' &&
        !schedulers.some(p => p.id === choice.schedulerId))) issues.push('Review the Booking Navigator for ' + role + '.');
  });
  return issues;
}

export function presenterReinforcementEnabled({ microphone, reinforcement }) {
  return reinforcement === true && ['USB', 'Analog'].includes(microphone);
}
