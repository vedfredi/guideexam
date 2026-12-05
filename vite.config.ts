import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(({ command }) => {
  const buildDate = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const stamp = `${buildDate.getUTCFullYear()}.${pad2(buildDate.getUTCMonth() + 1)}.${pad2(buildDate.getUTCDate())}-${pad2(buildDate.getUTCHours())}${pad2(buildDate.getUTCMinutes())}`;
  const shortHash = Math.random().toString(36).slice(2, 6);
  const appBuildId = command === 'build' ? `v${stamp}-${shortHash}` : 'dev';
  const appBuiltAt = buildDate.toISOString();

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(appBuildId),
      __APP_BUILT_AT__: JSON.stringify(appBuiltAt),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ and writes dist/version.json for zero-cache update detection
      {
        name: 'copy-unbundled-src-assets-and-version',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.join(distDir, 'version.json'),
              JSON.stringify(
                {buildId: appBuildId, builtAt: appBuiltAt},
                null,
                2
              ),
              'utf-8'
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: false,
      watch: null,
    },
  };
});
