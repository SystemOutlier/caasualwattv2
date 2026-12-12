import fs from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function isManagedContainerOrCloud(env: Record<string, string>): boolean {
  return Boolean(
    env.K_SERVICE ||
      env.CLOUD_RUN ||
      env.CODESPACES ||
      env.DOCKER_CONTAINER ||
      env.KUBERNETES_SERVICE_HOST ||
      fs.existsSync('/.dockerenv')
  );
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const defaultHost = isManagedContainerOrCloud(env) ? '0.0.0.0' : '127.0.0.1';
  const host = env.VITE_HOST || env.HOST || defaultHost;
  const port = Number(env.VITE_PORT || env.PORT) || 3000;
  const backendPort = Number(env.PORT) || 3000;

  const proxy =
    port !== backendPort
      ? {
          '/api': {
            target: `http://127.0.0.1:${backendPort}`,
            changeOrigin: true
          }
        }
      : undefined;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      host,
      port,
      allowedHosts: true,
      ...(proxy ? { proxy } : {})
    }
  };
});
