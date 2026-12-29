const scopes = [
  'spark-admin:devices_read', 'spark-admin:devices_write', 'spark:xapi_commands',
  'spark:xapi_statuses', 'spark:people_read', 'spark-admin:organizations_read',
].join(' ');
// Only the official build receives an approved hosted callback. Previews cannot sign in.
const redirectUri = import.meta.env?.PROD
  ? (import.meta.env.MODE === 'official' ? import.meta.env.VITE_INSTALLER_URL : undefined)
  : 'http://localhost:5180/';
const maxLifetime = 3 * 60 * 60 * 1000;
const storageKey = 'divisible-workspace-blueprint-webex-session';
const callbackType = 'blueprint-webex-callback';
const tokenPattern = /^[\w~+/.=-]{1,8192}$/;
const statePattern = /^[A-Za-z0-9_-]{43}$/;

function openCallbackChannel(state) {
  if (typeof BroadcastChannel === 'function') return new BroadcastChannel(callbackType + ':' + state);
}

export function receiveWebexCallback() {
  const url = new URL(location.href);
  if (url.origin + url.pathname !== redirectUri) return false;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const values = fragment.has('access_token') || fragment.has('error') ? fragment : url.searchParams;
  if (values !== fragment && (!values.has('state') || !values.has('error'))) return false;

  const state = values.get('state');
  const response = {
    type: callbackType,
    state,
    denied: values.has('error'),
    token: fragment.get('access_token'),
    tokenType: fragment.get('token_type'),
    expiresIn: Number(fragment.get('expires_in')),
  };
  history.replaceState(history.state, '', url.pathname);
  if (!statePattern.test(state ?? '')) return false;

  // Account federation can sever the popup's opener. Use a channel unique to this sign-in as well.
  const channel = openCallbackChannel(state);
  window.opener?.postMessage(response, url.origin);
  channel?.postMessage(response);
  channel?.close();
  window.close();
  return true;
}

function savedSession(clientId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (saved?.clientId === clientId && saved.requestedScopes === scopes && typeof saved.token === 'string' &&
        tokenPattern.test(saved.token) && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) {
      return saved;
    }
  } catch {
    // Browser settings can restrict session storage.
  }
}

function saveSession(session) {
  try {
    if (session) sessionStorage.setItem(storageKey, JSON.stringify(session));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Keep the current page usable if storage is unavailable.
  }
}

export function createWebexSession(clientId, onEnd, { qualification = false } = {}) {
  clientId = clientId?.trim();
  const address = location.origin + location.pathname;
  const configured = Boolean(clientId && redirectUri && (qualification
    ? !import.meta.env?.PROD && address === redirectUri + 'qualification.html'
    : address === redirectUri));
  const requestedScopes = qualification ? scopes.split(' ').filter(scope => scope !== 'spark-admin:devices_write').join(' ') : scopes;
  const expiryMessage = 'Webex Sign-In expired. Sign in again.';
  let session = configured && !qualification ? savedSession(clientId) : undefined;
  let expiryTimer;
  let attempt;

  function cancelSignIn() {
    attempt?.abort();
  }

  function clear(reason) {
    cancelSignIn();
    clearTimeout(expiryTimer);
    session = undefined;
    if (configured && !qualification) saveSession();
    if (reason) onEnd(reason);
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => clear(expiryMessage), session.expiresAt - Date.now());
  }

  if (session) scheduleExpiry();
  else if (configured && !qualification) saveSession();

  function accessToken() {
    if (session && Date.now() >= session.expiresAt) clear(expiryMessage);
    return session?.token;
  }

  function expiry() {
    if (!accessToken()) return undefined;
    return { expiresAt: session.expiresAt, tokenExpiresAt: session.tokenExpiresAt };
  }

  async function signIn() {
    if (!configured || attempt) throw new Error('Webex Sign-In is unavailable for this installer address.');
    const popup = window.open('about:blank', '_blank', 'popup,width=560,height=700');
    if (!popup) throw new Error('Allow the Webex sign-in popup and try again.');
    const controller = new AbortController();
    attempt = controller;
    const state = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const channel = openCallbackChannel(state);

    try {
      const authorization = new URL('https://webexapis.com/v1/authorize');
      authorization.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri,
        scope: requestedScopes,
        response_type: 'token', state, prompt: 'select_account',
      });
      const result = await new Promise((resolve, reject) => {
        function finish(error, response) {
          window.removeEventListener('message', receive);
          channel?.removeEventListener('message', receiveBroadcast);
          controller.signal.removeEventListener('abort', cancel);
          clearInterval(checkClosed);
          clearTimeout(timeout);
          if (error) reject(error);
          else resolve(response);
        }
        function cancel() { finish(new Error('Webex Sign-In was canceled. Try again to sign in.')); }
        function accept(response) {
          if (response?.type === callbackType && response.state === state) finish(null, response);
        }
        function receive(event) {
          if (event.source === popup && event.origin === location.origin) accept(event.data);
        }
        function receiveBroadcast(event) {
          if (event.origin === location.origin) accept(event.data);
        }
        const timeout = setTimeout(() => finish(new Error('Webex Sign-In timed out. Try again.')), 5 * 60_000);
        const checkClosed = channel ? undefined : setInterval(() => { if (popup.closed) cancel(); }, 1000);
        window.addEventListener('message', receive);
        channel?.addEventListener('message', receiveBroadcast);
        controller.signal.addEventListener('abort', cancel, { once: true });
        popup.location.replace(authorization.href);
      });
      controller.signal.throwIfAborted();
      if (result.denied) throw new Error('Webex access was not granted.');
      if (typeof result.token !== 'string' || !tokenPattern.test(result.token) ||
          (result.tokenType != null && !/^bearer$/i.test(result.tokenType)) ||
          !Number.isFinite(result.expiresIn) || result.expiresIn <= 0) {
        throw new Error('Webex did not return an active session.');
      }
      const startedAt = Date.now();
      const tokenExpiresAt = startedAt + result.expiresIn * 1000;
      session = { clientId, requestedScopes, token: result.token, expiresAt: Math.min(startedAt + maxLifetime, tokenExpiresAt), tokenExpiresAt };
      if (!qualification) saveSession(session);
      scheduleExpiry();
    } finally {
      channel?.close();
      if (!popup.closed) popup.close();
      attempt = undefined;
    }
  }
  return { configured, accessToken, expiry, signIn, cancelSignIn, clear };
}
