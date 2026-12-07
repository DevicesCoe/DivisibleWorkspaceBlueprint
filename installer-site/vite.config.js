import { defineConfig, loadEnv } from 'vite';
import { localWebex } from './server/webex-local.mjs';

export default defineConfig(({ command, mode, isPreview }) => {
  const fixtures = mode === 'fixtures';
  const localDev = command === 'serve' && !isPreview && (fixtures || mode === 'local-releases');
  const localSettings = localDev ? loadEnv(mode, process.cwd(), 'VITE_WEBEX_') : {};
  const useLocalWebex = Boolean(localSettings.VITE_WEBEX_CLIENT_ID?.trim());
  return {
    plugins: useLocalWebex ? [localWebex()] : [],
    define: { 'import.meta.env.BLUEPRINT_LOCAL_WEBEX': JSON.stringify(useLocalWebex) },
    base: './',
    publicDir: mode === 'local-releases' ? '.generated-releases' : (fixtures ? '.generated-fixtures' : '.generated'),
    server: { port: 5180, strictPort: true },
    build: { outDir: fixtures ? 'dist-fixtures' : 'dist' },
  };
});
