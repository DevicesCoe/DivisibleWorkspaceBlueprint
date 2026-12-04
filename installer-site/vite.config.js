import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const fixtures = mode === 'fixtures';
  return {
    base: './',
    publicDir: fixtures ? '.generated-fixtures' : '.generated',
    server: { port: 5180, strictPort: true },
    build: { outDir: fixtures ? 'dist-fixtures' : 'dist' },
  };
});
