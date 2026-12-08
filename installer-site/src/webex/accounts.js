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

function activeAdmin(user) {
  return flag(user.Active) && roles(user).some((role) => role.toUpperCase() === 'ADMIN');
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
      const accounts = [...listed.values()].map((user) => ({
        username: user.Username,
        active: flag(user.Active),
        roles: roles(user),
        rolesKnown: hasRoles(user),
      }));
      return { ready: accounts.some(({ active, roles: userRoles, rolesKnown }) => rolesKnown && active && userRoles.some((role) => role.toUpperCase() === 'ADMIN')),
        checked: true, accounts };
    } catch {
      return { ready: false, checked: false, accounts: [] };
    }
  }));
}

export async function provisionAccounts(api, scope, credentials, signal) {
  return Promise.all(scope.map(async (device, index) => {
    const { username, password } = credentials[index];
    try {
      const users = await listAccounts(api, device, signal);
      if (users.has(username)) return { verified: false, message: 'That username already exists. Choose another account name.' };
      await api.command(device.id, 'UserManagement.User.Add', {
        Username: username, Passphrase: password, Role: ['Admin'], Active: 'True', PassphraseChangeRequired: 'False',
      }, signal);
      const created = (await inspectAccounts(api, [device], signal))[0];
      if (!created?.checked || !created.accounts.some((user) => user.username === username && user.rolesKnown && activeAdmin({ Active: user.active, Role: user.roles }))) {
        return { verified: false, message: 'The new active administrator could not be verified.' };
      }
      return { verified: true, message: 'The new active administrator was verified.' };
    } catch {
      return { verified: false, message: 'Webex could not confirm account creation. Check Users in the Codec Web UI and read the accounts again.' };
    }
  }));
}
