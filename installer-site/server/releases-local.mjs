import { createCatalog, packagePublishedReleases, upstreamPublisher } from '../scripts/release-catalog.mjs';
import { manifestName, runtimeFiles } from '../src/releases.js';

const installer = new URL('http://localhost:5180/');
const releasePath = /^\/releases\/(v?\d+\.\d+\.\d+)\/(release-manifest\.json|DWS_Core\.js|DWS_Audio\.js|DWS_Images\.js|DWS_Node\.js)$/;
const assetNames = new Set([manifestName, ...Object.keys(runtimeFiles)]);

function reply(response, status, body = '') {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

export function localReleaseCatalog({
  repository = process.env.DWS_RELEASE_REPO?.trim() || upstreamPublisher,
  token = process.env.GITHUB_TOKEN || '',
} = {}) {
  let packagedAssets;

  function loadAssets() {
    if (!packagedAssets) {
      packagedAssets = packagePublishedReleases(repository, { token }).then((packages) => {
        const assets = new Map();
        const catalog = createCatalog(packages, false);
        assets.set('/releases/catalog.json', {
          body: Buffer.from(JSON.stringify(catalog)),
          type: 'application/json; charset=utf-8',
        });
        for (const { tag, assets: releaseAssets } of packages) {
          for (const [name, body] of releaseAssets) {
            if (assetNames.has(name)) {
              assets.set('/releases/' + tag + '/' + name, {
                body,
                type: name === manifestName ? 'application/json; charset=utf-8' : 'text/javascript; charset=utf-8',
              });
            }
          }
        }
        return assets;
      }).catch((error) => {
        packagedAssets = undefined;
        throw error;
      });
    }
    return packagedAssets;
  }

  return {
    name: 'blueprint-local-release-catalog',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        let url;
        try { url = new URL(request.url, installer); } catch { return next(); }
        if (!url.pathname.startsWith('/releases/')) return next();
        if (url.origin !== installer.origin || request.headers.host !== installer.host ||
            request.headers['sec-fetch-site'] !== 'same-origin' ||
            (request.headers.origin && request.headers.origin !== installer.origin)) return reply(response, 403);
        if (request.method !== 'GET' && request.method !== 'HEAD') return reply(response, 405);
        if (url.pathname !== '/releases/catalog.json' && !releasePath.test(url.pathname)) return reply(response, 404);

        void (async () => {
          try {
            const assets = await loadAssets();
            const asset = assets.get(url.pathname);
            if (!asset) return reply(response, 404);
            if (response.destroyed || response.writableEnded) return;
            response.writeHead(200, {
              'Cache-Control': 'no-store',
              'Content-Length': asset.body.length,
              'Content-Type': asset.type,
              'X-Content-Type-Options': 'nosniff',
            });
            response.end(request.method === 'HEAD' ? undefined : asset.body);
          } catch (error) {
            console.warn('Unable to load local GitHub releases:', error.message);
            reply(response, 502, 'Unable to load the GitHub release catalog.');
          }
        })();
      });
    },
  };
}
