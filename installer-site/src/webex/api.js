import { codecModel, normalizeHost, normalizeSerial, supportedCodecModels } from '../device.js';
import { blueprintVersionTag, deploymentTagPatch, isBlueprintVersionTag } from './tags.js';

const base = new URL('https://webexapis.com/v1/');
const text = (value) => typeof value === 'string' ? value.trim() : '';
const texts = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
const softwareExperienceByPlatform = new Map([
  ['cisco', 'cisco'],
  ['microsoftteamsroom', 'mtr'],
  ['microsoftteamsrooms', 'mtr'],
  ['zoomrooms', 'zoom'],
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
  const compatible = supportedCodecModels.includes(codecModel(product));
  const tags = texts(record.tags);
  const xapi = permissions.some((permission) => ['xapi', 'xapi:all'].includes(permission.toLowerCase()));
  const hasIssues = ['connectedwithissues', 'issues', 'onlinewithissues'].includes(connection);
  const online = hasIssues || ['connected', 'online'].includes(connection);
  const offline = connection.startsWith('offline') || connection === 'disconnected';
  const status = hasIssues ? 'Online with issues' : online ? 'Online' : offline ? 'Offline' : 'Status unknown';
  const video = type === 'roomdesk' || (!type && compatible);
  const hasManagementAccess = Boolean(xapi && host && serial);
  const supportedExperience = softwareExperience === 'cisco' || softwareExperience === 'mtr';
  return {
    id, serial, status, ip, host, name, product, tags, softwareExperience, video, hasManagementAccess, compatible,
    selectable: video && hasManagementAccess && online && compatible && supportedExperience,
  };
}

export function sameWebexTarget(observed, selected) {
  return Boolean(observed?.selectable && observed.softwareExperience &&
    observed.softwareExperience === selected.softwareExperience && observed.id === selected.id &&
    observed.serial === selected.serial && observed.host === selected.host);
}

function nextPage(link, current) {
  const next = link?.match(/<([^>]+)>\s*;\s*rel="?next"?/i)?.[1];
  if (!next) return null;
  const url = new URL(next, current);
  if (url.pathname === '/v1/devices/') url.pathname = '/v1/devices';
  return url;
}

export function createWebexApi(session, { local = false } = {}) {
  async function request(path, { body, method = 'GET', signal } = {}) {
    const url = new URL(path, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) {
      throw new Error('Webex sent an invalid inventory continuation.');
    }
    const token = session.accessToken();
    if (!token) throw new Error('Sign in to Webex again.');
    const destination = local ? '/webex/api' + url.pathname + url.search : url;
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
      if (response.status === 429) throw new Error('Webex is limiting requests. Wait before retrying.');
      if (response.status === 401) throw new Error('Sign in to Webex again.');
      throw new Error('Webex could not complete the operation.');
    }
    return response;
  }

  async function inventory(softwareExperience, signal) {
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
        if (!records.size || !session.accessToken() || signal?.aborted) throw error;
        partial = 'Some device inventory is unavailable. Refresh to retry.';
        break;
      }
    }
    const devices = [...records.values()]
      .filter((device) => device.video && device.softwareExperience &&
        (device.softwareExperience !== softwareExperience || device.hasManagementAccess))
      .map((device) => ({ ...device, selectable: device.selectable && device.softwareExperience === softwareExperience }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { devices, partial };
  }

  async function command(id, name, arguments_, signal) {
    const response = await request('xapi/command/' + name, {
      method: 'POST', signal, body: { deviceId: id, arguments: arguments_ },
    });
    const data = await response.json();
    if (!data?.result || typeof data.result !== 'object') throw new Error('The Codec did not confirm the command.');
    return data.result;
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

  async function updateBlueprintTags(device, signal, releaseTag) {
    const current = await deviceDetails(device.id, signal);
    if (!sameWebexTarget(current, device)) return current;
    const path = 'devices/' + encodeURIComponent(device.id);
    const versionTag = blueprintVersionTag(releaseTag);
    const patch = deploymentTagPatch(current.tags, versionTag);
    if (!patch) return current;
    const body = [local ? { op: 'replace', path: 'dws_version', value: [versionTag] } : patch];
    await request(path, { method: 'PATCH', signal, body });
    const updated = await deviceDetails(device.id, signal);
    const retained = current.tags.filter((tag) => !isBlueprintVersionTag(tag));
    if (deploymentTagPatch(updated.tags, versionTag) || !retained.every((tag) => updated.tags.includes(tag))) {
      throw new Error('Webex did not confirm that the DWS tags were added and existing tags were retained.');
    }
    return updated;
  }

  return { inventory, command, deviceDetails, updateBlueprintTags, accountDetails };
}
