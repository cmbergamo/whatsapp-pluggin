import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import fs from 'node:fs';
import { build as esbuildBuild } from 'esbuild';

function buildContentScriptsPlugin() {
  return {
    name: 'build-content-scripts-iife',
    async closeBundle() {
      const distDir = resolve(__dirname, 'dist');
      const contentDist = resolve(distDir, 'content');
      fs.mkdirSync(contentDist, { recursive: true });

      // 1. Compila injected.ts como IIFE auto-contido (sem imports externos)
      console.log('[Vite-Plugin] Compilando content/injected.ts como IIFE...');
      await esbuildBuild({
        entryPoints: [resolve(__dirname, 'src/content/injected.ts')],
        outfile: resolve(contentDist, 'injected.js'),
        bundle: true,
        format: 'iife',
        target: ['chrome100'],
        minify: false
      });

      // 2. Compila isolated.ts como IIFE auto-contido (sem imports externos)
      console.log('[Vite-Plugin] Compilando content/isolated.ts como IIFE...');
      await esbuildBuild({
        entryPoints: [resolve(__dirname, 'src/content/isolated.ts')],
        outfile: resolve(contentDist, 'isolated.js'),
        bundle: true,
        format: 'iife',
        target: ['chrome100'],
        minify: false
      });

      // 3. Copia manifest.json
      fs.copyFileSync(resolve(__dirname, 'manifest.json'), resolve(distDir, 'manifest.json'));

      // 4. Copia icons
      const iconsDist = resolve(distDir, 'icons');
      fs.mkdirSync(iconsDist, { recursive: true });
      const iconsSrc = resolve(__dirname, 'icons');
      if (fs.existsSync(iconsSrc)) {
        for (const file of fs.readdirSync(iconsSrc)) {
          fs.copyFileSync(resolve(iconsSrc, file), resolve(iconsDist, file));
        }
      }

      // 5. Copia vendor (sql-wasm.wasm)
      const vendorDist = resolve(distDir, 'vendor');
      fs.mkdirSync(vendorDist, { recursive: true });
      const vendorSrc = resolve(__dirname, 'vendor');
      if (fs.existsSync(vendorSrc)) {
        for (const file of fs.readdirSync(vendorSrc)) {
          fs.copyFileSync(resolve(vendorSrc, file), resolve(vendorDist, file));
        }
      }

      console.log('[Vite-Plugin] Build de content scripts IIFE e cópia de assets concluídos com sucesso!');
    }
  };
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    buildContentScriptsPlugin()
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'popup.html'),
        offscreen: resolve(__dirname, 'offscreen.html'),
        'background/index': resolve(__dirname, 'src/background/index.ts')
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name].[ext]'
      }
    }
  }
});
