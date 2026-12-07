const scopes = ['spark-admin:devices_read', 'spark-admin:devices_write', 'spark:xapi_commands'];
const maxLifetime = 3 * 60 * 60 * 1000;
const channel = 'blueprint-webex-pkce';

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function receiveWebexCallback() {
  if (!window.opener) return false;
  const url = new URL(location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const values = hash.has('state') ? hash : url.searchParams;
  if (!values.has('state') || (!values.has('code') && !values.has('error'))) return false;
  history.replaceState(null, '', url.pathname);
  window.opener.postMessage({
    channel, state: values.get('state'), code: values.get('code'), denied: values.has('error'),
  }, url.origin);
  window.close();
  return true;
}

export function createWebexSession({ clientId, brokerUrl, redirects, local = false }, onEnd) {
  const redirect = new URL(location.pathname, location.origin);
  let broker;
  try {
    const url = new URL(brokerUrl);
    const loopbackBroker = local && redirect.origin === 'http://localhost:5180' &&
      url.href === 'http://localhost:5180/webex/token';
    if ((url.protocol === 'https:' || loopbackBroker) &&
        !url.username && !url.password && !url.search && !url.hash) broker = url;
  } catch {
    // A build without a configured exchange service can still use Local Workflow.
  }
  const configured = Boolean(clientId && broker && redirects.includes(redirect.href));
  let token;
  let expiresAt = 0;
  let expiryTimer;
  let attempt;

  function clear(reason) {
    attempt?.abort();
    attempt = undefined;
    clearTimeout(expiryTimer);
    token = undefined;
    expiresAt = 0;
    if (reason) onEnd(reason);
  }

  function accessToken() {
    if (token && Date.now() >= expiresAt) clear('Webex Sign-In expired. Sign in again.');
    return token;
  }

  async function signIn() {
    if (!configured || attempt) throw new Error('Webex Sign-In is unavailable for this installer address.');
    const popup = window.open('about:blank', '_blank', 'popup,width=560,height=700');
    if (!popup) throw new Error('Allow the Webex sign-in popup and try again.');
    const controller = new AbortController();
    attempt = controller;
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    try {
      const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      controller.signal.throwIfAborted();
      const authorization = new URL('https://webexapis.com/v1/authorize');
      authorization.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect.href, scope: scopes.join(' '),
        response_type: 'code', state, code_challenge_method: 'S256', code_challenge: challenge,
      });
      const code = await new Promise((resolve, reject) => {
        function finish(error, code) {
          window.removeEventListener('message', receive);
          controller.signal.removeEventListener('abort', cancel);
          clearInterval(checkClosed);
          clearTimeout(timeout);
          if (error) reject(error);
          else resolve(code);
        }
        function cancel() { finish(new Error('Webex Sign-In was interrupted.')); }
        function receive(event) {
          if (event.source !== popup || event.origin !== redirect.origin || event.data?.channel !== channel) return;
          if (event.data.state !== state) return finish(new Error('The Webex response did not match this sign-in. Try again.'));
          if (event.data.denied || typeof event.data.code !== 'string') return finish(new Error('Webex access was not granted.'));
          finish(null, event.data.code);
        }
        const timeout = setTimeout(cancel, 5 * 60_000);
        const checkClosed = setInterval(() => { if (popup.closed) cancel(); }, 1000);
        window.addEventListener('message', receive);
        controller.signal.addEventListener('abort', cancel, { once: true });
        popup.location.replace(authorization.href);
      });
      const response = await fetch(broker, {
        method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, verifier, redirectUri: redirect.href }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) throw new Error('The Webex code exchange failed. Check the integration setup and retry.');
      const result = await response.json();
      if (typeof result.access_token !== 'string' || !result.access_token || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
        throw new Error('Webex did not return an active session.');
      }
      controller.signal.throwIfAborted();
      const lifetime = Math.min(maxLifetime, result.expires_in * 1000);
      token = result.access_token;
      expiresAt = Date.now() + lifetime;
      expiryTimer = setTimeout(() => clear('Webex Sign-In expired. Sign in again.'), lifetime);
    } finally {
      if (!popup.closed) popup.close();
      if (attempt === controller) attempt = undefined;
    }
  }
  return { configured, accessToken, signIn, clear };
}
