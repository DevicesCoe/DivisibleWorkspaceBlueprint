export function simulatedCodecs(reviewed, { scenario, operations = [] } = {}) {
  const devices = [reviewed.primary, ...reviewed.nodeChecks.map(({ observed }) => observed)].map((observed, index) => ({
    observed,
    index,
    macros: new Map(),
    settings: new Map(),
    running: false,
  }));

  return async (target, index) => {
    operations.push(['open', index]);
    const device = devices[index];
    if (index === 2 && scenario === 'node-2-unavailable') throw new Error('Simulated codec offline');
    const inventory = () => ({ ...device.observed,
      activeCalls: index === 2 && scenario === 'node-2-busy' ? 1 : device.observed.activeCalls,
      macros: [...device.macros].map(([name, { active }]) => ({ name, active })),
    });

    return {
      close() { operations.push(['close', index]); },
      async readIdentity() {
        return index === 2 && scenario === 'node-2-mismatch' ? 'WRONG-SERIAL' : target.serial;
      },
      async readChecks() { return inventory(); },
      async readNodeChecks() { return inventory(); },
      async readActiveCalls() { return inventory().activeCalls; },
      async readSwitch() {
        if (scenario === 'switch-outdated') return { state: 'failed', message: 'Simulated unsupported IOS XE release.' };
        if (scenario === 'switch-unavailable') return { state: 'unavailable', message: 'Simulated switch status unavailable.' };
        return { state: 'verified', version: '17.15' };
      },
      async saveMacro(name, source) {
        operations.push(['save', index, name]);
        if (index === 2 && scenario === 'node-2-write-failed') throw new Error('Simulated Node 2 write failure');
        device.macros.set(name, { active: false, source });
      },
      async readMacro(name) {
        operations.push(['read', index, name]);
        if (index === 2 && scenario === 'node-2-readback-failed' && name === 'DWS_State') return null;
        return device.macros.get(name);
      },
      async setMacroActive(name, active) {
        operations.push([active ? 'activate' : 'deactivate', index, name]);
        device.macros.get(name).active = active;
      },
      async setSetting(path, value) {
        operations.push(['set', index, path.join(' ')]);
        device.settings.set(path.join(' '), value);
      },
      async readSetting(path) { return device.settings.get(path.join(' ')); },
      async restartRuntime() {
        operations.push(['restart', index]);
        device.running = true;
        if (index) {
          device.settings.set('Video Input Connector 2 Name', 'First Screen from Primary');
          device.settings.set('Standby Control', 'On');
        }
      },
      async runtimeRunning() { return device.running; },
      async readSplitWidget() { return scenario === 'primary-not-split' ? 'Combined' : 'Split'; },
    };
  };
}
