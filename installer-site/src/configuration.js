import { normalizeHost } from './device.js';

function nodeFields(number) {
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'codec-settings';
  fieldset.innerHTML = `
    <legend>Node ${number}</legend>
    <div class="configuration-fields">
      <label>
        <span>Hostname or IP address</span>
        <input name="host" type="text" spellcheck="false" autocapitalize="none" required>
      </label>
      <label>
        <span>Room alias</span>
        <input name="alias" type="text" required>
      </label>
      <label>
        <span>Codec model</span>
        <select name="model" required>
          <option value="">Select the codec model</option>
          <option>Codec EQ</option>
          <option>Codec Pro</option>
          <option>Codec Pro G2</option>
        </select>
      </label>
      <label>
        <span>Displays</span>
        <select name="displays">
          <option value="1">One display</option>
          <option value="2">Two displays</option>
        </select>
      </label>
      <label>
        <span>Presenter PTZ connection</span>
        <select name="presenter">
          <option>None</option>
          <option>IP</option>
          <option>HDMI</option>
        </select>
      </label>
    </div>
  `;
  return fieldset;
}

export function mountConfiguration(form) {
  const nodes = [nodeFields(1), nodeFields(2)];
  form.querySelector('#node-settings').append(...nodes);
  const microphone = form.querySelector('#presenter-mic');
  const ducking = form.querySelector('#audio-ducking');

  function syncAudio() {
    ducking.disabled = !['usb', 'analog'].includes(microphone.value);
    if (ducking.disabled) ducking.checked = false;
  }
  microphone.addEventListener('change', syncAudio);
  syncAudio();

  function setTopology(threeWay) {
    nodes[1].hidden = !threeWay;
    nodes[1].disabled = !threeWay;
  }

  function setPeripherals(peripherals) {
    const selected = microphone.value;
    const microphones = new Map();
    for (const { type, serial, name } of peripherals ?? []) {
      if (type === 'AudioMicrophone' && serial) microphones.set(serial, name || 'Cisco IP microphone');
    }
    microphone.replaceChildren(
      new Option('Select the presenter microphone', ''),
      ...Array.from(microphones, ([serial, name]) => new Option(name + ' · ' + serial, 'ip:' + serial)),
      new Option('USB', 'usb'),
      new Option('Analog', 'analog'),
    );
    if (peripherals == null) microphone.add(new Option('Cisco IP microphone · inventory unavailable', 'ip'));
    if (Array.from(microphone.options).some(({ value }) => value === selected)) microphone.value = selected;
    syncAudio();
  }

  function values() {
    const network = nodes.filter((node) => !node.disabled).map((node) =>
      Object.fromEntries(Array.from(node.querySelectorAll('[name]'), (field) => [field.name, field.value.trim()])));
    return {
      nodes: network,
      automation: form.querySelector('#camera-automation').value,
      microphone: microphone.value ? microphone.selectedOptions[0].textContent : 'Not selected',
      ducking: ducking.checked,
    };
  }

  form.addEventListener('input', () => {
    for (const field of form.querySelectorAll('[name]')) field.setCustomValidity('');
  });

  function validate(primaryHost) {
    const hosts = new Set(primaryHost ? [primaryHost] : []);
    for (const node of nodes.filter((node) => !node.disabled)) {
      const hostField = node.querySelector('[name="host"]');
      const alias = node.querySelector('[name="alias"]');
      const presenter = node.querySelector('[name="presenter"]');
      const model = node.querySelector('[name="model"]').value;
      const displays = node.querySelector('[name="displays"]').value;
      hostField.setCustomValidity('');
      if (hostField.value) {
        try {
          const host = normalizeHost(hostField.value);
          if (hosts.has(host)) hostField.setCustomValidity('Each codec must have a different address.');
          hosts.add(host);
        } catch {
          hostField.setCustomValidity('Enter a valid hostname or IP address for this Node.');
        }
      }
      alias.setCustomValidity(alias.value && !alias.value.trim() ? 'Enter a room alias for this Node.' : '');
      let conflict = '';
      if (model === 'Codec Pro' && presenter.value === 'IP') {
        conflict = 'Codec Pro requires HDMI for the Presenter PTZ.';
      } else if (model === 'Codec EQ' && displays === '2' && presenter.value === 'HDMI') {
        conflict = 'Choose IP for the Presenter PTZ when a Codec EQ uses two displays.';
      }
      presenter.setCustomValidity(conflict);
    }
    return form.reportValidity();
  }

  return { setTopology, setPeripherals, validate, values };
}
