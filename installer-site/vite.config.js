import { defineConfig, loadEnv } from 'vite';
import { localWebex } from './server/webex-local.mjs';

export default defineConfig(({ command, mode, isPreview }) => {
  const fixtures = mode === 'fixtures';
  const localDev = command === 'serve' && !isPreview && (fixtures || mode === 'local-releases');
  const localSettings = localDev ? loadEnv(mode, process.cwd(), 'WEBEX_') : {};
  const { WEBEX_CLIENT_ID: clientId, WEBEX_CLIENT_SECRET: clientSecret } = localSettings;
  const useLocalWebex = Boolean(clientId && clientSecret);
  return {
    plugins: useLocalWebex ? [localWebex(clientId, clientSecret)] : [],
    define: { 'import.meta.env.BLUEPRINT_LOCAL_WEBEX_CLIENT_ID': JSON.stringify(useLocalWebex ? clientId : '') },
    base: './',
    publicDir: mode === 'local-releases' ? '.generated-releases' : (fixtures ? '.generated-fixtures' : '.generated'),
    server: { port: 5180, strictPort: true },
    build: { outDir: fixtures ? 'dist-fixtures' : 'dist' },
  };
});
