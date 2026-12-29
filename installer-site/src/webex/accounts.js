import { sameWebexTarget } from './api.js';
import { prepareValidation, validatePeers } from './validation.js';

function flag(value) {
  return value === true || (typeof value === 'string' && value.toLowerCase() === 'true');
}

function roles(user) {
  const value = user.Role ?? user.Roles;
  const values = Array.isArray(value) ? value : [value];
  return values.map((role) => String(role?.Role ?? role?.Value ?? role ?? '').trim()).filter(Boolean);
}

function hasRoles(user) {
  return Object.hasOwn(user, 'Role') || Object.hasOwn(user, 'Roles');
}

function isAdmin(account) {
  return account.roles.some((role) => role.toUpperCase() === 'ADMIN');
}

async function listAccounts(api, device, signal) {
  const result = await api.command(device.id, 'UserManagement.User.List', { Limit: 0 }, signal);
  const users = new Map();
  if (!Object.hasOwn(result, 'User')) {
    if (result.TotalRows === 0 || result.TotalRows === '0') return users;
    throw new Error('The Codec did not provide an account list.');
  }
  const records = Array.isArray(result.User) ? result.User : [result.User];
  for (const user of records) {
    if (typeof user?.Username !== 'string' || !user.Username || users.has(user.Username)) {
      throw new Error('The Codec account list could not be verified.');
    }
    users.set(user.Username, user);
  }
  return users;
}

export async function inspectAccounts(api, scope, signal) {
  return Promise.all(scope.map(async (device) => {
    try {
      const listed = await listAccounts(api, device, signal);
      const accounts = [...listed.values()].filter((user) => flag(user.Active)).map((user) => ({
        username: user.Username,
        roles: roles(user),
        rolesKnown: hasRoles(user),
      }));
      return { checked: true, accounts };
    } catch {
      return { checked: false, accounts: [] };
    }
  }));
}

export function sharedAdminUsernames(results) {
  if (!results?.length || results.some(({ checked }) => !checked)) return [];
  const [primary, ...nodes] = results.map(({ accounts }) => new Set(accounts.filter(isAdmin).map(({ username }) => username)));
  return [...primary].filter((username) => !username.includes(':') && nodes.every((admins) => admins.has(username)))
    .sort((left, right) => left.localeCompare(right));
}

export async function verifyExistingAccount(api, scope, credentials, signal) {
  const results = await inspectAccounts(api, scope, signal);
  signal?.throwIfAborted();
  const unverified = { results, verified: scope.map(() => false) };
  if (!sharedAdminUsernames(results).includes(credentials.username)) return unverified;

  // Confirm the current destinations and command availability before sending credentials.
  const current = await Promise.all(scope.map(async (device) =>
    sameWebexTarget(await api.deviceDetails(device.id, signal), device)));
  if (!current.every(Boolean)) return unverified;
  const [primary, node1] = scope;
  if (!await prepareValidation(api, [primary.id, node1.id], signal)) return unverified;
  signal?.throwIfAborted();
  // Wait for cleanup on both senders even if one validation fails.
  const senders = await Promise.allSettled([
    validatePeers(api, node1.id, [primary], credentials, signal),
    validatePeers(api, primary.id, scope.slice(1), credentials, signal),
  ]);
  signal?.throwIfAborted();
  const failed = senders.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return { results, verified: senders.flatMap(result => result.value) };
}

export async function reviewAccountChanges(api, scope, username, signal) {
  return Promise.all(scope.map(async (device) => {
    let users;
    try {
      users = await listAccounts(api, device, signal);
    } catch {
      signal?.throwIfAborted();
      throw new Error('Could not read the accounts on ' + device.name + '. Check xAPI access and try again.');
    }
    const existing = users.get(username);
    if (!existing) return 'create';
    if (!flag(existing.Active) || !isAdmin({ roles: roles(existing) })) {
      throw new Error('The account on ' + device.name + ' must already be active with the Admin role to update its password. Choose a different username.');
    }
    return 'update';
  }));
}

export async function provisionAccounts(api, scope, { username, password }, reviewed, signal) {
  const current = await reviewAccountChanges(api, scope, username, signal);
  signal?.throwIfAborted();
  if (current.some((action, index) => action !== reviewed[index])) {
    throw new Error('The Codec accounts changed. Review the account changes again.');
  }

  async function apply(device, action) {
    try {
      if (action === 'create') {
        await api.command(device.id, 'UserManagement.User.Add', {
          Username: username, Passphrase: password, Role: ['Admin'], Active: 'True', PassphraseChangeRequired: 'False',
        }, signal);
      } else {
        await api.command(device.id, 'UserManagement.User.Passphrase.Set', {
          Username: username, NewPassphrase: password, YourPassphrase: '',
        }, signal);
      }
      const [accountList] = await inspectAccounts(api, [device], signal);
      if (!accountList.checked || !accountList.accounts.some((user) => user.username === username && isAdmin(user))) {
        return { verified: false, message: 'Could not verify the active Admin account after the change.' };
      }
      return { verified: true, message: action === 'create' ? 'Active Admin account created.' : 'Password update confirmed by Webex.' };
    } catch {
      return { verified: false, message: 'Webex could not confirm the ' + (action === 'create' ? 'account creation' : 'password update') + '. Check Users in the Codec Web UI.' };
    }
  }

  const results = Array(scope.length);
  for (const action of ['create', 'update']) {
    signal?.throwIfAborted();
    await Promise.all(scope.map(async (device, index) => {
      if (current[index] === action) results[index] = await apply(device, action);
    }));
    if (results.some(({ verified }) => !verified)) break;
  }
  return Array.from(results, (result) => result ?? { verified: false, message: 'Password update skipped because account creation could not be verified.' });
}
