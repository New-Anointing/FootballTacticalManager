import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** With FTM_LOCAL_API=1 the dev server also answers /api, on an in-memory database (see server/devApi.ts). */
function localApi(): Plugin {
  return {
    name: 'ftm-local-api',
    apply: 'serve',
    async configureServer(server) {
      if (!process.env.FTM_LOCAL_API) return;
      const { devApi } = await import('./server/devApi');
      server.middlewares.use(devApi(process.env));
    },
  };
}

export default defineConfig({
  plugins: [react(), localApi()],
  // Server tests hash real passwords (scrypt), which can take several seconds each on a busy machine.
  test: { globals: true, environment: 'node', testTimeout: 30_000 },
});
