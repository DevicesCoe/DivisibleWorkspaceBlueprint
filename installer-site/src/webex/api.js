import { codecModel, codecModelsForExperience, connectedCameraInventory,
  normalizeHost, normalizeSerial, peripheralInventory, supportedCodecModels } from '../device.js';
import { peripheralStatusNames } from './peripheral-status.js';
import { missingBlueprintTags } from './tags.js';

const base = new URL('https://webexapis.com/v1/');
const text = (value) => typeof value === 'string' ? value.trim() : '';
const texts = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
const sameDeviceId = (observed, selected) => typeof observed === 'string' && observed.replace(/=+$/, '') === selected.replace(/=+$/, '');
const softwareExperienceByPlatform = new Map([
  ['cisco', 'cisco'],
  ['microsoftteamsroom', 'mtr'],
  ['microsoftteamsrooms', 'mtr'],
]);

function avatarUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^(?:avatar|avatar-prod-[a-z0-9-]+)\.webexcontent\.com$/i.test(url.hostname)) return url.href;
  } catch {
    // A Webex account can omit the avatar.
  }
}

function deviceRecord(record) {
  const id = text(record?.id);
  if (!id) return null;
  const serial = normalizeSerial(text(record.serial));
  const connection = text(record.connectionStatus).toLowerCase().replace(/[-_\s]+/g, '');
  const permissions = texts(record.permissions);
  const ip = text(record.ip);
  let host;
  try { host = normalizeHost(ip); } catch { /* No usable management address. */ }
  const name = text(record.displayName) || serial || 'Unnamed Codec';
  const product = text(record.product);
  const type = text(record.type).toLowerCase();
  const softwareExperience = softwareExperienceByPlatform.get(text(record.devicePlatform).toLowerCase());
  const model = codecModel(product);
  const compatible = codecModelsForExperience(softwareExperience).includes(model);
  const tags = texts(record.tags);
  const xapi = permissions.some((permission) => ['xapi', 'xapi:all'].includes(permission.toLowerCase()));
  const online = ['connected', 'online', 'connectedwithissues', 'issues', 'onlinewithissues'].includes(connection);
  const video = type === 'roomdesk' || (!type && supportedCodecModels.includes(model));
  const hasManagementAccess = Boolean(xapi && host && serial);
  return {
    id, serial, online, ip, host, name, model, product, tags, softwareExperience, video, hasManagementAccess,
    selectable: Boolean(softwareExperience && video && hasManagementAccess && online && compatible),
  };
}

export function sameWebexTarget(observed, selected) {
  return Boolean(observed?.selectable && observed.softwareExperience &&
    observed.softwareExperience === selected.softwareExperience && observed.id === selected.id &&
    observed.serial === selected.serial && observed.host === selected.host && observed.model === selected.model);
}

export const codecHttpSettings = Object.freeze({
  'HttpClient.Mode': 'On',
  'HttpClient.AllowInsecureHTTPS': 'True',
});

function nextPage(link, current) {
  const next = link?.match(/<([^>]+)>\s*;\s*rel="?next"?/i)?.[1];
  if (!next) return null;
  const url = new URL(next, current);
  if (url.pathname === '/v1/devices/') url.pathname = '/v1/devices';
  return url;
}

function waitForRead(seconds, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, seconds * 1000);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function createWebexApi(session, { local = false, validationTemplate, qualification = false } = {}) {
  async function request(path, { body, method = 'GET', signal, retryRead = false } = {}) {
    const url = new URL(path, base);
    if (qualification && method !== 'GET' && !(method === 'POST' &&
        ['/v1/xapi/command/Macros.Runtime.Status', '/v1/xapi/command/Macros.Macro.Get'].includes(url.pathname))) {
      throw new Error('Qualification is read-only.');
    }
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) {
      throw new Error('Webex sent an invalid inventory continuation.');
    }
    const token = session.accessToken();
    if (!token) throw new Error('Sign in to Webex again.');
    const destination = !import.meta.env?.PROD && local ? '/webex/api' + url.pathname + url.search : url;
    const response = await fetch(destination, {
      method, redirect: 'error', cache: 'no-store', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + token, ...(body && {
        'Content-Type': method === 'PATCH' ? 'application/json-patch+json' : 'application/json',
      }) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    });
    if (response.status === 401) session.clear('Webex access expired or was revoked. Sign in again.');
    if (!response.ok) {
      if (response.status === 403) throw new Error('Webex did not grant permission for this operation.', { cause: 403 });
      if (response.status === 429) {
        // Retry a configuration GET once. Never replay a write or shorten a server delay.
        const delay = response.headers.get('Retry-After') ?? '60';
        if (retryRead && method === 'GET' && /^\d+$/.test(delay) && Number(delay) <= 90) {
          await waitForRead(Number(delay), signal);
          signal?.throwIfAborted();
          return request(path, { signal });
        }
        const error = new Error('Webex is limiting requests. Wait before retrying.', { cause: 429 });
        if (/^\d+$/.test(delay) && Number.isSafeInteger(Number(delay))) error.retryAfter = Number(delay);
        throw error;
      }
      if (response.status === 401) throw new Error('Sign in to Webex again.', { cause: 401 });
      throw new Error('Webex could not complete the operation.', qualification || method === 'PATCH' ? { cause: response.status } : undefined);
    }
    return response;
  }

  async function inventory(softwareExperience, codecModels, signal) {
    const records = new Map();
    const visited = new Set();
    let partial = '';
    let page = new URL('devices?max=100', base);
    while (page) {
      try {
        if (visited.has(page.href) || visited.size >= 100 || page.pathname !== '/v1/devices') {
          throw new Error('Inventory pagination could not be completed.');
        }
        visited.add(page.href);
        const response = await request(page, { signal });
        const result = await response.json();
        if (!Array.isArray(result.items)) throw new Error('Webex returned an unreadable inventory page.');
        for (const item of result.items) {
          const device = deviceRecord(item);
          if (device) records.set(device.id, device);
        }
        page = nextPage(response.headers.get('Link'), page);
      } catch (error) {
        if (qualification || !records.size || !session.accessToken() || signal?.aborted) throw error;
        partial = 'Some device inventory is unavailable. Refresh to retry.';
        break;
      }
    }
    const devices = [...records.values()]
      .filter((device) => device.softwareExperience && device.softwareExperience === softwareExperience &&
        device.online && device.video && device.hasManagementAccess && codecModels.includes(device.model))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { devices, partial };
  }

  async function command(id, name, arguments_, signal, body, targetIds) {
    const response = await request('xapi/command/' + name, {
      method: 'POST', signal, body: { deviceId: id, arguments: arguments_, body, targetIds: local ? targetIds : undefined },
    });
    const data = await response.json();
    if (data?.result === null && sameDeviceId(data.deviceId, id) &&
        /^(?:Message\.Send|Macros\.Macro\.(?:Activate|Deactivate|Remove|Save)|Macros\.Runtime\.Restart)$/.test(name)) return {};
    if (!data?.result || typeof data.result !== 'object' || ((qualification || data.deviceId != null) && !sameDeviceId(data.deviceId, id))) {
      throw new Error('The Codec did not confirm the command.');
    }
    if (data.result.status && String(data.result.status).toLowerCase() !== 'ok') throw new Error('The Codec did not confirm the command.');
    return data.result;
  }

  async function status(id, names, signal) {
    const query = new URLSearchParams({ deviceId: id });
    for (const name of names) query.append('name', name);
    const response = await request('xapi/status/?' + query, { signal });
    const { deviceId, result } = await response.json();
    if (!sameDeviceId(deviceId, id) || !result || typeof result !== 'object' || Array.isArray(result)) {
      throw new Error('Webex did not return status for the selected Codec.');
    }
    return result;
  }

  async function commandSchema(id, names, signal) {
    const query = new URLSearchParams({ deviceId: id });
    for (const name of names) query.append('command', name);
    const response = await request('xapi/schema?' + query, { signal });
    const devices = await response.json();
    const commands = Array.isArray(devices) && devices.find(({ deviceId }) => sameDeviceId(deviceId, id))?.commands;
    if (!commands || typeof commands !== 'object') throw new Error('Could not read the Webex command schema for the selected Codec.');
    return commands;
  }

  async function configurationItem(id, key, signal) {
    const query = new URLSearchParams({ deviceId: id, key });
    const response = await request('deviceConfigurations?' + query, { signal, retryRead: !qualification });
    const { deviceId, items } = await response.json();
    if (qualification && sameDeviceId(deviceId, id) && !Object.hasOwn(items ?? {}, key)) {
      throw new Error('Requested setting missing.', { cause: 'missing setting' });
    }
    if (!sameDeviceId(deviceId, id) || !Object.hasOwn(items ?? {}, key)) throw new Error('Webex did not return the requested Codec setting.');
    return items[key];
  }

  async function configuration(id, key, signal) {
    return (await configurationItem(id, key, signal)).value;
  }

  // Device Configurations accepts ordered JSON Patch operations. A single
  // request avoids a burst of writes and must acknowledge every requested key.
  async function setConfigurations(id, settings, signal) {
    const query = new URLSearchParams({ deviceId: id });
    const body = settings.map(([key, value]) => ({ op: 'replace', path: key + '/sources/configured/value', value }));
    const response = await request('deviceConfigurations?' + query, { method: 'PATCH', body, signal });
    const { deviceId, items } = await response.json();
    if (!sameDeviceId(deviceId, id) || !settings.every(([key]) => Object.hasOwn(items ?? {}, key))) {
      throw new Error('Webex did not confirm the Codec setting change.');
    }
    return {};
  }

  function setConfiguration(id, key, value, signal) {
    return setConfigurations(id, [[key, value]], signal);
  }

  async function readPeripherals(id, signal) {
    const result = await status(id, peripheralStatusNames, signal);
    const statusTree = (value) => value && typeof value === 'object' && !Array.isArray(value);
    if (Object.entries(result).some(([name, branch]) => !['Peripherals', 'Cameras'].includes(name) || !statusTree(branch))) {
      throw new Error('Webex did not return a readable peripheral inventory.');
    }
    const { ConnectedDevice: peripheralStatus = [] } = result.Peripherals ?? {};
    const { Camera: cameraStatus = [] } = result.Cameras ?? {};
    const devices = peripheralInventory(peripheralStatus);
    const cameras = connectedCameraInventory(cameraStatus);
    if (!devices || !cameras) throw new Error('Webex did not return a readable peripheral inventory.');
    const reportedSerials = new Set(devices.map(({ serial }) => normalizeSerial(serial ?? '')).filter(Boolean));
    return [...devices, ...cameras.filter(({ serial }) => !reportedSerials.has(normalizeSerial(serial ?? '')))];
  }

  async function accountDetails(signal) {
    let person;
    try {
      person = await (await request('people/me', { signal })).json();
    } catch (error) {
      signal.throwIfAborted();
      if (error?.cause === 403) return { needsAuthorization: true };
      throw error;
    }
    const orgId = text(person?.orgId);
    let organization = '';
    let needsAuthorization = false;
    let organizationUnavailable = false;
    if (orgId) {
      try {
        const details = await (await request('organizations/' + encodeURIComponent(orgId), { signal })).json();
        if (details?.id === orgId) organization = text(details.displayName);
        organizationUnavailable = !organization;
      } catch (error) {
        signal.throwIfAborted();
        if (qualification) throw error;
        needsAuthorization = error?.cause === 403;
        organizationUnavailable = !needsAuthorization;
      }
    }
    return {
      name: text(person?.displayName), email: texts(person?.emails).map(text).find(Boolean), orgId, organization,
      avatar: avatarUrl(person?.avatar), needsAuthorization, organizationUnavailable,
    };
  }

  async function deviceDetails(id, signal) {
    const path = 'devices/' + encodeURIComponent(id);
    const current = deviceRecord(await (await request(path, { signal })).json());
    if (!current || current.id !== id) throw new Error('Could not verify the selected Webex device.');
    return current;
  }

  async function updateBlueprintTags(device, signal) {
    const current = await deviceDetails(device.id, signal);
    if (!sameWebexTarget(current, device)) return current;
    const path = 'devices/' + encodeURIComponent(device.id);
    const missing = missingBlueprintTags(current);
    if (!missing.length) return current;
    const body = [{ op: 'add', path: 'tags', value: missing }];
    await request(path, { method: 'PATCH', signal, body });
    const updated = await deviceDetails(device.id, signal);
    if (missingBlueprintTags(updated).length || !current.tags.every((tag) => updated.tags.includes(tag))) {
      throw new Error('Webex did not confirm that the DWS tags were added and existing tags were retained.');
    }
    return updated;
  }

  return { inventory, command, status, commandSchema, configuration, configurationItem, setConfiguration, setConfigurations, validationTemplate,
    readPeripherals, deviceDetails, updateBlueprintTags, accountDetails };
}
