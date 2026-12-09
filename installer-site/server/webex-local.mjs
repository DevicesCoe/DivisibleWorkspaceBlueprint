import { blueprintTags, deploymentTagPatch, isBlueprintVersionTag } from '../src/webex/tags.js';

const installer = new URL('http://localhost:5180/');
const webex = new URL('https://webexapis.com');
const apiPrefix = '/webex/api';
const devicePath = /^\/v1\/devices\/[a-z0-9_-]+(?:%3d|=){0,2}$/i;
const organizationPath = /^\/v1\/organizations\/[a-z0-9_-]+(?:%3d|=){0,2}$/i;
const accountCommand = /^\/v1\/xapi\/command\/UserManagement\.User\.(List|Add)$/;

async function readWebexBody(request) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 8192) throw new Error('Body too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function mediaTypeFor(method, path, search) {
  if (method === 'GET' && (path === '/v1/devices' || (!search && devicePath.test(path)))) return '';
  if (method === 'GET' && !search && (path === '/v1/people/me' || organizationPath.test(path))) return '';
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
  let versionTag;
  if (mediaType) {
    if (request.headers['content-type'] !== mediaType) return reply(response, 415);
    try {
      const data = await readWebexBody(request);
      if (!data || typeof data !== 'object') return reply(response, 400);
      if (request.method === 'PATCH') {
        const patch = Array.isArray(data) && data.length === 1 && data[0];
        const value = patch?.value;
        if (!Array.isArray(value) || !value.length) return reply(response, 400);
        if (patch.op === 'replace' && patch.path === 'dws_version' && value.length === 1 && isBlueprintVersionTag(value[0])) {
          versionTag = value[0];
        } else {
          if (patch.op !== 'add' || patch.path !== 'tags' || value.length > blueprintTags.length ||
              new Set(value).size !== value.length || value.some((tag) => !blueprintTags.includes(tag))) return reply(response, 400);
          body = JSON.stringify([{ op: 'add', path: 'tags', value }]);
        }
      } else {
        body = JSON.stringify(data);
      }
    } catch {
      return reply(response, 400);
    }
    headers['Content-Type'] = mediaType;
  }

  try {
    const destination = new URL(path + resource.search, webex);
    if (versionTag) {
      const snapshot = await fetch(destination, {
        headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (!snapshot.ok) return reply(response, snapshot.status);
      const device = await snapshot.json();
      const tags = device?.tags ?? [];
      if (typeof device?.id !== 'string' || !Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string')) {
        return reply(response, 502);
      }
      const patch = deploymentTagPatch(tags, versionTag);
      if (!patch) return reply(response, 204);
      const etag = snapshot.headers.get('ETag');
      if (patch.op === 'replace' && etag && !etag.startsWith('W/')) headers['If-Match'] = etag;
      body = JSON.stringify([patch]);
    }
    const upstream = await fetch(destination, {
      method: request.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!upstream.ok) return reply(response, upstream.status);
    reply(response, upstream.status, { body: await upstream.text(), link: upstream.headers.get('Link') });
  } catch {
    reply(response, 502);
  }
}

export function localWebex() {
  return {
    name: 'blueprint-local-webex',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        let url;
        try { url = new URL(request.url, installer); } catch { return next(); }
        if (!url.pathname.startsWith(apiPrefix + '/')) return next();
        if (url.origin !== installer.origin || request.headers.host !== installer.host ||
            request.headers['sec-fetch-site'] !== 'same-origin' ||
            (request.headers.origin && request.headers.origin !== installer.origin)) return reply(response, 403);
        void relay(request, response, url);
      });
    },
  };
}
