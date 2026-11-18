import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

import runtimeErrorOverlay from '@replit/vite-plugin-runtime-error-modal';
import { resolveStatusBasePath, resolveStatusPort } from './vite-env.mjs';

const port = resolveStatusPort(process.env.PORT);
const basePath = resolveStatusBasePath(process.env.BASE_PATH);

export default defineConfig(async ({ command }) => {
  const isDevelopmentServer = command === 'serve';

  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      ...(isDevelopmentServer ? [runtimeErrorOverlay()] : []),
      ...(isDevelopmentServer && process.env.REPL_ID !== undefined
        ? [
            await import('@replit/vite-plugin-cartographer').then((m) =>
              m.cartographer({
                root: path.resolve(import.meta.dirname, '..'),
              }),
            ),
            await import('@replit/vite-plugin-dev-banner').then((m) =>
              m.devBanner(),
            ),
          ]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'src'),
        '@assets': path.resolve(
          import.meta.dirname,
          '..',
          '..',
          'attached_assets',
        ),
      },
      dedupe: ['react', 'react-dom'],
    },
    root: path.resolve(import.meta.dirname),
    build: {
      outDir: path.resolve(import.meta.dirname, 'dist/public'),
      emptyOutDir: true,
    },
    server: {
      port,
      strictPort: true,
      host: '0.0.0.0',
      allowedHosts: true,
      fs: {
        strict: true,
      },
    },
    preview: {
      port,
      strictPort: true,
      host: '0.0.0.0',
      allowedHosts: true,
    },
  };
});
