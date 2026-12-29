import { normalizeHost, normalizeSerial } from './device.js';
import { setDropdownOptions } from './dropdown.js';

export function ciscoPresenterMicrophoneOptions(peripherals = []) {
  const bySerial = new Map();
  const withoutSerial = [];
  for (const { type, serial, name } of peripherals ?? []) {
    if (type !== 'AudioMicrophone') continue;
    const label = name || 'Cisco IP microphone';
    if (serial) bySerial.set(serial, label);
    else withoutSerial.push(label);
  }
  return [
    ...Array.from(bySerial, ([serial, name]) => ({
      value: 'ip:' + serial, name, description: serial, disabled: bySerial.size < 2,
    })),
    ...withoutSerial.map((name, index) => ({
      value: 'no-serial-' + index, name, description: 'Serial number unavailable', disabled: true,
    })),
  ];
}

export function presenterMicrophoneOptions(peripherals) {
  const ciscoOptions = ciscoPresenterMicrophoneOptions(peripherals)
    .filter(({ disabled }) => !disabled)
    .map(({ value, name, description }) => [value, name + ' · ' + description]);
  return [['none', 'None'], ...ciscoOptions, ['usb', 'USB'], ['analog', 'Analog']];
}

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
        <span>Expected serial number</span>
        <input name="serial" type="text" spellcheck="false" autocapitalize="characters" required>
      </label>
      <label>
        <span>Room alias</span>
        <input name="alias" type="text" required>
      </label>
      <label>
        <span>Codec model</span>
        <select name="model" required>
          <option value="" disabled selected>Select an option</option>
          <option value="" disabled aria-hidden="true">&nbsp;</option>
          <option>Codec EQ</option>
          <option>Codec Pro</option>
          <option>Codec Pro G2</option>
        </select>
      </label>
      <label>
        <span>Displays</span>
        <select name="displays" required>
          <option value="" disabled selected>Select an option</option>
          <option value="" disabled aria-hidden="true">&nbsp;</option>
          <option value="1">One display</option>
          <option value="2">Two displays</option>
        </select>
      </label>
      <label>
        <span>Presenter PTZ connection</span>
        <select name="presenter" required>
          <option value="" disabled selected>Select an option</option>
          <option value="" disabled aria-hidden="true">&nbsp;</option>
          <option>None</option>
          <option>IP</option>
          <option>HDMI</option>
        </select>
      </label>
    </div>
    <button class="link-button" type="button" data-node-web-ui>Open Node Web UI</button>
  `;
  const host = fieldset.querySelector('[name="host"]');
  fieldset.querySelector('[data-node-web-ui]').addEventListener('click', () => {
    try {
      window.open('https://' + normalizeHost(host.value), '_blank', 'noopener,noreferrer');
    } catch {
      host.setCustomValidity('Enter a valid hostname or IP address for this Node.');
      host.reportValidity();
    }
  });
  return fieldset;
}

export function mountConfiguration(form) {
  const nodes = [nodeFields(1), nodeFields(2)];
  form.querySelector('#node-settings').append(...nodes);
  const microphone = form.querySelector('#presenter-mic');
  const reinforcement = form.querySelector('#audio-reinforcement');
  const nodeUser = form.querySelector('#runtime-node-user');
  const nodePassword = form.querySelector('#runtime-node-password');
  const switchUser = form.querySelector('#runtime-switch-user');
  const switchPassword = form.querySelector('#runtime-switch-password');
  const pin = form.querySelector('#advanced-pin');
  const runtimeFields = [nodeUser, nodePassword, switchUser, switchPassword, pin];

  function syncAudio() {
    reinforcement.disabled = !['usb', 'analog'].includes(microphone.value);
    if (reinforcement.disabled) reinforcement.checked = false;
  }
  microphone.addEventListener('change', syncAudio);
  syncAudio();

  function setTopology(threeWay) {
    nodes[1].hidden = !threeWay;
    nodes[1].disabled = !threeWay;
  }

  function setPeripherals(peripherals) {
    setDropdownOptions(microphone, presenterMicrophoneOptions(peripherals), microphone.value);
    syncAudio();
  }

  function values() {
    const network = nodes.filter((node) => !node.disabled).map((node) =>
      Object.fromEntries(Array.from(node.querySelectorAll('[name]'), (field) => [field.name, field.value.trim()])));
    return {
      nodes: network,
      automation: form.querySelector('#camera-automation').value,
      microphone: microphone.value ? microphone.selectedOptions[0].textContent : 'Not selected',
      microphoneSource: microphone.value,
      reinforcement: reinforcement.checked,
    };
  }

  form.addEventListener('input', () => {
    for (const field of form.querySelectorAll('[name]')) field.setCustomValidity('');
    nodeUser.setCustomValidity('');
    switchUser.setCustomValidity('');
  });

  function validate(primary) {
    const hosts = new Set(primary ? [primary.host] : []);
    const serials = new Set(primary ? [primary.serial] : []);
    for (const field of [nodeUser, switchUser]) {
      field.setCustomValidity(field.value && (!field.value.trim() || field.value.includes(':'))
        ? 'Enter the account username without a colon.' : '');
    }
    for (const node of nodes.filter((node) => !node.disabled)) {
      const hostField = node.querySelector('[name="host"]');
      const serialField = node.querySelector('[name="serial"]');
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
      const serial = normalizeSerial(serialField.value);
      serialField.setCustomValidity('');
      if (serialField.value && !serial) serialField.setCustomValidity('Enter the expected Node serial number.');
      else if (serials.has(serial)) serialField.setCustomValidity('Each codec must have a different serial number.');
      else if (serial) serials.add(serial);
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

  function credentials() {
    return {
      nodes: { username: nodeUser.value.trim(), password: nodePassword.value },
      switch: { username: switchUser.value.trim(), password: switchPassword.value },
      pin: pin.value,
    };
  }

  function clearCredentials() {
    for (const field of runtimeFields) field.value = '';
  }

  return { setTopology, setPeripherals, validate, values, credentials, clearCredentials };
}
