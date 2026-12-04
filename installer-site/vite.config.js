import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const fixtures = mode === 'fixtures';
  return {
    base: './',
    publicDir: mode === 'local-releases' ? '.generated-releases' : (fixtures ? '.generated-fixtures' : '.generated'),
    server: { port: 5180, strictPort: true },
    build: { outDir: fixtures ? 'dist-fixtures' : 'dist' },
  };
});
