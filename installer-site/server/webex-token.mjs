import { createServer } from 'node:http';
import { webexTokenHandler } from './webex-exchange.mjs';

const { WEBEX_CLIENT_ID, WEBEX_CLIENT_SECRET, WEBEX_REDIRECT_URIS = '', PORT = '8787' } = process.env;
createServer(webexTokenHandler({
  clientId: WEBEX_CLIENT_ID,
  clientSecret: WEBEX_CLIENT_SECRET,
  redirectUris: WEBEX_REDIRECT_URIS.split(',').map((uri) => uri.trim()).filter(Boolean),
})).listen(Number(PORT), '127.0.0.1');
