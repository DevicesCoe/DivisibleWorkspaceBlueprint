import { readWebexBody, webexTokenHandler } from './webex-exchange.mjs';

const installer = new URL('http://localhost:5180/');
const webex = new URL('https://webexapis.com');
const apiPrefix = '/webex/api';
const devicePath = /^\/v1\/devices\/[a-z0-9_-]+(?:%3d|=){0,2}$/i;
const accountCommand = /^\/v1\/xapi\/command\/UserManagement\.User\.(List|Add)$/;

function mediaTypeFor(method, path, search) {
  if (method === 'GET' && (path === '/v1/devices' || (!search && devicePath.test(path)))) return '';
  if (!search && method === 'PATCH' && devicePath.test(path)) return 'application/json-patch+json';
  if (!search && method === 'POST' && accountCommand.test(path)) return 'application/json';
  return null;
}

function reply(response, status, { body, link } = {}) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    ...(link && { Link: link }),
  });
  response.end(body);
}

async function relay(request, response, resource) {
  const path = resource.pathname.slice(apiPrefix.length);
  const mediaType = mediaTypeFor(request.method, path, resource.search);
  if (mediaType === null) return reply(response, 404);
  const authorization = request.headers.authorization;
  if (typeof authorization !== 'string' || !/^Bearer [\w~+/.=-]{1,8192}$/.test(authorization)) {
    return reply(response, 401);
  }

  const headers = { Authorization: authorization, Accept: 'application/json' };
  let body;
  if (mediaType) {
    if (request.headers['content-type'] !== mediaType) return reply(response, 415);
    try {
      const data = await readWebexBody(request);
      if (!data || typeof data !== 'object') return reply(response, 400);
      if (request.method === 'PATCH' && (
        !Array.isArray(data) || data.length !== 1 || data[0]?.op !== 'add' || data[0]?.path !== 'tags' ||
        !Array.isArray(data[0]?.value) || data[0].value.length !== 1 || data[0].value[0] !== 'dws'
      )) return reply(response, 400);
      body = JSON.stringify(data);
    } catch {
      return reply(response, 400);
    }
    headers['Content-Type'] = mediaType;
  }

  try {
    const upstream = await fetch(new URL(path + resource.search, webex), {
      method: request.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!upstream.ok) return reply(response, upstream.status);
    reply(response, upstream.status, { body: await upstream.text(), link: upstream.headers.get('Link') });
  } catch {
    reply(response, 502);
  }
}

export function localWebex(clientId, clientSecret) {
  const exchange = webexTokenHandler({ clientId, clientSecret, redirectUris: [installer.href] });
  return {
    name: 'blueprint-local-webex',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        let url;
        try { url = new URL(request.url, installer); } catch { return next(); }
        const token = url.pathname === '/webex/token';
        if (!token && !url.pathname.startsWith(apiPrefix + '/')) return next();
        if (url.origin !== installer.origin || request.headers.host !== installer.host ||
            request.headers['sec-fetch-site'] !== 'same-origin' ||
            (request.headers.origin && request.headers.origin !== installer.origin)) return reply(response, 403);
        if (token) void exchange(request, response);
        else void relay(request, response, url);
      });
    },
  };
}
