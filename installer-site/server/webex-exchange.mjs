export async function readWebexBody(request) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 8192) throw new Error('Body too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function webexTokenHandler({ clientId, clientSecret, redirectUris }) {
  const redirects = new Map(redirectUris.map((value) => {
    const url = new URL(value.trim());
    if ((url.protocol !== 'https:' && url.origin !== 'http://localhost:5180') ||
        url.username || url.password || url.search || url.hash) throw new Error('Invalid Webex redirect URI.');
    return [url.href, url.origin];
  }));
  if (!clientId || !clientSecret || !redirects.size) {
    throw new Error('Set the Webex integration and its exact redirect URIs on the server.');
  }
  const origins = new Set(redirects.values());

  return async (request, response) => {
    const origin = request.headers.origin;
    const reply = (status, body) => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        Vary: 'Origin',
        ...(origins.has(origin) && {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        }),
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.url !== '/webex/token') return reply(404);
    if (!origins.has(origin)) return reply(403);
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') return reply(415);
    let input;
    try { input = await readWebexBody(request); } catch { return reply(400); }
    if (!input || typeof input.code !== 'string' || !input.code || input.code.length > 4096 ||
        typeof input.verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier) ||
        redirects.get(input.redirectUri) !== origin) return reply(400);

    try {
      const result = await fetch('https://webexapis.com/v1/access_token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
          redirect_uri: input.redirectUri, code: input.code, code_verifier: input.verifier,
        }),
      });
      if (!result.ok) return reply(502);
      const { access_token, expires_in } = await result.json();
      if (typeof access_token !== 'string' || !access_token || !Number.isFinite(expires_in) || expires_in <= 0) {
        return reply(502);
      }
      return reply(200, { access_token, expires_in: Math.min(expires_in, 10_800) });
    } catch {
      return reply(502);
    }
  };
}
