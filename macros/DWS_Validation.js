/*========================================================================//
This file is part of the Divisible Workspace Blueprint deployment

Macro Author:  
Mark Lula
Cisco Systems

Contributing Engineers:
Svein Terje Steffensen
Robert(Bobby) McGonigle Jr
Chase Voisin
William Mills
Community Contributors

Complete details for this macro are available on Github:
https://cs.co/dwsblueprint

//=========================================================================//
//                    **** DO NOT EDIT BELOW HERE ****                     //
//=========================================================================*/

/**
 * Divisible Workspace Blueprint installer, temporary validation helper v1.
 * Generated with OpenAI Codex for RoomOS QuickJS. Requires xapi and an installer
 * job appended at upload. Never log messages, HTTP errors, headers or bodies.
 */
import xapi from 'xapi';

/** Keep only fields consumed by the installer's existing Catalyst checks. */
const switchFields = [
  'Cisco-IOS-XE-device-hardware-oper:device-hardware-data', 'device-hardware',
  'device-inventory', 'part-number', 'serial-number', 'device-system-data', 'software-version',
  'Cisco-IOS-XE-native:native', 'hostname', 'interface', 'Vlan', 'name', 'ip', 'address', 'primary', 'mask',
  'Cisco-IOS-XE-native:GigabitEthernet', 'switchport-config', 'switchport',
  'Cisco-IOS-XE-switch:access', 'access', 'vlan', 'Cisco-IOS-XE-switch:mode', 'mode',
];

/**
 * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Get/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.HttpClient.Post/
 */
async function request(url, token, codec, save, errors, index) {
  function failure(reason, code) {
    const status = Number(code);
    if (status === 401 || status === 403) reason = 'authorization';
    if (status === 408 || status === 504) reason = 'timeout';
    errors[index] = reason;
    return null;
  }
  const params = {
    Url: url, Timeout: 5, AllowInsecureHTTPS: 'True', ResponseSizeLimit: codec ? 4096 : 32768,
    ResultBody: save ? 'None' : 'PlainText', Header: ['Authorization: Basic ' + token],
  };
  if (!codec) params.Header.unshift('Accept: application/yang-data+json');
  try {
    if (save) params.Header.push('Content-Type: application/yang-data+json');
    const response = save ? await xapi.Command.HttpClient.Post(params, '{}') : await xapi.Command.HttpClient.Get(params);
    if (!response || (response.status && response.status !== 'OK')) return failure('response', response && response.StatusCode);
    const status = Number(response.StatusCode);
    if (save && response.StatusCode == null && response.status === 'OK') return { status: null };
    if (save) return status >= 200 && status < 300 ? { status } : failure('response', status);
    if (status !== 200 || typeof response.Body !== 'string') return failure('response', status);
    if (!codec) {
      const data = JSON.parse(response.Body);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return failure('malformed');
      return { status, body: JSON.stringify(data, switchFields) };
    }
    const serials = response.Body.match(/<SerialNumber\b[^>]*>[^<]*<\/SerialNumber>/g);
    if (!serials || serials.length !== 1) return failure('malformed');
    return serials[0].split('>')[1].split('<')[0].trim() || failure('malformed');
  } catch (error) {
    if (error instanceof SyntaxError) return failure('malformed');
    const details = error && (error.data || error);
    const timeout = details && /time[ -]?out|timed out/i.test(String(details.Reason || details.message || ''));
    return failure(timeout ? 'timeout' : 'transport', details && details.StatusCode);
  }
}

/**
 * Only a dedicated Primary staging job may change this setting. Check the
 * device again before writing and return only the verified outcome.
 * @roomosxapi https://roomos.cisco.com/xapi/Configuration.Audio.ConnectorSetup/
 * @roomosxapi https://roomos.cisco.com/xapi/Status.SystemUnit.ProductPlatform/
 * @roomosxapi https://roomos.cisco.com/xapi/Status.SystemUnit.State.NumberOfActiveCalls/
 */
async function ensureManualAudio(expired) {
  try {
    if (await xapi.Status.SystemUnit.ProductPlatform.get() !== 'Codec Pro G2') return false;
    const current = await xapi.Config.Audio.ConnectorSetup.get();
    if (current === 'Manual') return true;
    if (current !== 'Auto') return false;
    const calls = await xapi.Status.SystemUnit.State.NumberOfActiveCalls.get();
    if ((calls !== 0 && calls !== '0') || expired()) return false;
    await xapi.Config.Audio.ConnectorSetup.set('Manual');
    return await xapi.Config.Audio.ConnectorSetup.get() === 'Manual';
  } catch (error) {
    return false;
  }
}

/**
 * Publish only filtered results as an inactive, comment-only record. The
 * installer removes both records. Expiry covers a disconnected installer.
 * @roomosxapi https://roomos.cisco.com/xapi/Event.Message.Send/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Macros.Macro.Get/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Macros.Macro.Save/
 * @roomosxapi https://roomos.cisco.com/xapi/Command.Macros.Macro.Remove/
 */
async function start(job) {
  const resultName = job.name + '_Result';
  const steps = job.manualAudio ? 1 : job.pads.length;
  let step = 0;
  let pending = false;
  let unsubscribe;
  let stopped = false;
  const expired = () => stopped || Date.now() >= job.expires;
  async function remove(Name) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await xapi.Command.Macros.Macro.Remove({ Name }); } catch (error) {
        // A lost acknowledgement may still mean the record was removed.
      }
      try {
        if (!(await macroNames()).includes(Name)) return;
      } catch (error) {
        // Verify cleanup independently of the command acknowledgement.
      }
    }
    console.warn('DWS validation cleanup unconfirmed.');
  }
  async function expire(reason = 'Expired') {
    if (!stopped) {
      if (reason === 'Unknown') console.warn('DWS validation helper inventory unconfirmed. Starting cleanup.');
      else console.log('DWS validation helper ' + reason + '. Starting cleanup.');
    }
    stopped = true;
    if (unsubscribe) unsubscribe();
    unsubscribe = undefined;
    await remove(resultName);
    await remove(job.name);
  }
  if (expired()) return expire();
  setTimeout(expire, Math.min(180000, job.expires - Date.now()));
  // Cache filtered results only. Never retain the token or repeat a completed HTTP step.
  let completed;
  async function macroNames() {
    const state = await xapi.Command.Macros.Macro.Get({ Content: 'False' });
    if (!state || (state.status && state.status !== 'OK')) throw new Error('Inventory unavailable');
    return [].concat(state.Macro || []).map(item => item.Name.replace(/\.js$/i, ''));
  }
  function helperState(names) {
    if (expired()) return 'Expired';
    return names.includes(job.name) ? 'Present' : 'Absent';
  }
  async function readHelperState() {
    for (let attempt = 0; attempt < 3 && !expired(); attempt++) {
      try {
        const names = await macroNames();
        return helperState(names);
      } catch (error) {
        // Resolve the outcome of a possible late write before another Save.
      }
    }
    return expired() ? 'Expired' : 'Unknown';
  }
  async function publish(record) {
    const content = '// ' + JSON.stringify(record).replace(/\u2028|\u2029/g, ' ');
    for (let attempt = 0; attempt < 3 && !expired(); attempt++) {
      try {
        const names = await macroNames();
        const before = helperState(names);
        if (before !== 'Present') {
          await expire(before);
          return false;
        }
        // A restarted helper cannot start the job again over a previous receipt.
        if (!record.step && names.includes(resultName)) return false;
        let result;
        try {
          result = await xapi.Command.Macros.Macro.Save({
            Name: resultName, Transpile: 'False', Overwrite: record.step ? 'True' : 'False'
          }, content);
        } finally {
          // A pending Save may finish after expiry or installer cleanup, even
          // when the acknowledgement is lost. Remove only this job's receipt.
          const after = await readHelperState();
          if (after !== 'Present') await expire(after);
        }
        if (result && result.status === 'OK') return !expired();
      } catch (error) {
        // Only retry the inactive result record, including after a lost acknowledgement.
      }
    }
    return false;
  }
  async function receive(text) {
    const prefix = job.name + ':' + step + ':';
    if (pending || expired() || step >= steps || typeof text !== 'string' || !text.startsWith(prefix)) return;
    const masked = text.slice(prefix.length);
    const pad = job.pads[step];
    if (job.manualAudio ? masked !== '01' : masked.length !== pad.length * 2 || !/^[0-9a-f]+$/.test(masked)) return;
    pending = true;
    try {
      if (!completed && job.manualAudio) {
        const verified = await ensureManualAudio(expired);
        completed = { name: job.name, expires: job.expires, step: step + 1, results: [verified] };
      } else if (!completed) {
        const token = pad.map((byte, i) => String.fromCharCode(byte ^ parseInt(masked.slice(i * 2, i * 2 + 2), 16))).join('');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(token)) return;
        const save = step === 1;
        const urls = save ? [job.save] : job.reads;
        const errors = [];
        const results = await Promise.all(urls.map((url, i) => request(url, token, job.codec, save, errors, i)));
        completed = { name: job.name, expires: job.expires, step: step + 1, results, errors };
      }
      if (!(await publish(completed))) return;
      completed = undefined;
      step++;
      if (step === steps && unsubscribe) {
        unsubscribe();
        unsubscribe = undefined;
      }
    } finally {
      pending = false;
    }
  }
  if (!(await publish({ name: job.name, expires: job.expires, step, results: [] }))) return;
  unsubscribe = xapi.Event.Message.Send.Text.on(text => {
    return receive(text).catch(() => console.warn('DWS validation result unavailable.'));
  });
}
