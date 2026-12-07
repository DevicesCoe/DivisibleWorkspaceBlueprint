function activeAdmin(user) {
  const roles = Array.isArray(user.Role) ? user.Role : [user.Role];
  return [true, 'True'].includes(user.Active) && roles.some((role) =>
    String(role?.Value ?? role).toUpperCase() === 'ADMIN');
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
      const users = await listAccounts(api, device, signal);
      return { ready: [...users.values()].some(activeAdmin), checked: true };
    } catch {
      return { ready: false, checked: false };
    }
  }));
}

export async function provisionAccounts(api, scope, credentials, signal) {
  return Promise.all(scope.map(async (device, index) => {
    const { username, password } = credentials[index];
    try {
      const users = await listAccounts(api, device, signal);
      if (users.has(username)) return { message: 'That username already exists. Use it for Local Sign-In or choose another.' };
      await api.command(device.id, 'UserManagement.User.Add', {
        Username: username, Passphrase: password, Role: ['Admin'], Active: 'True', PassphraseChangeRequired: 'False',
      }, signal);
      const created = (await listAccounts(api, device, signal)).get(username);
      if (!created || !activeAdmin(created)) return { message: 'The new active administrator could not be verified.' };
      return { message: 'The new active administrator was verified.' };
    } catch {
      return { message: 'Webex could not confirm account creation. Check Users in the Codec Web UI and read the accounts again.' };
    }
  }));
}
