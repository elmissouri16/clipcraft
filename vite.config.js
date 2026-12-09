import {fileURLToPath} from 'node:url';
import { build, defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fontFormats from './build/font-formats.cjs';

// The page's strict CSP blocks Vite's inline hot-reload client, so it is only applied to builds.
const prodOnlyCsp = {
  name: 'prod-only-csp',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
};

const graphics3d = {
  name: 'clipcraft-3d-sandbox',
  async buildStart() {
    await build({ configFile: false, logLevel: 'warn', build: {
      outDir: 'electron/graphics/generated', emptyOutDir: true,
      lib: { entry: 'electron/graphics/scene3dRuntime.js', name: 'ClipCraftScene3d', formats: ['iife'], fileName: () => 'scene3d.js' },
    } });
  },
};

export default defineConfig({
  plugins: [react(), prodOnlyCsp, graphics3d],
  resolve: { alias: { 'clipcraft/internal/export-formats': fileURLToPath(new URL('./shared/exportFormats.cjs', import.meta.url)), 'clipcraft/internal/service-contract': fileURLToPath(new URL('./shared/extensionServices.cjs', import.meta.url)), 'clipcraft/internal/shortcut-contract': fileURLToPath(new URL('./shared/pluginShortcuts.cjs', import.meta.url)) } },
  css: { postcss: { plugins: [fontFormats] } },
  server: { port: 5173, strictPort: true },
  // Only the app's page: otherwise the dependency scan also crawls build output such as android/build.
  optimizeDeps: { entries: ['index.html'], include: ['clipcraft/internal/export-formats','clipcraft/internal/shortcut-contract','clipcraft/internal/service-contract'] },
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
});
