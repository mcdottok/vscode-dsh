import { buildSync } from 'esbuild'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath } from 'vite'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

// A linked package's peer can point to a different worktree, even at the
// same version. Hooks and their renderer must share one instance per realm.
const localRequire = createRequire(import.meta.url)
const reactAliases = {
  react: normalizePath(dirname(localRequire.resolve('react/package.json'))),
  'react-dom': normalizePath(dirname(localRequire.resolve('react-dom/package.json'))),
}

export default defineConfig({
  // Extension assets live below a Webview resource URI, never at the origin root.
  base: './',
  plugins: [react()],
  // A private React root and module loader, serialized exclusively for sandboxed srcdoc.
  define: {
    __DSH_PLUGIN_BOOTSTRAP__: JSON.stringify(
      buildSync({
        entryPoints: [resolve(import.meta.dirname, 'src/features/plugin-pages/bootstrap.ts')],
        platform: 'browser',
        alias: {
          ...reactAliases,
          scheduler: createRequire(localRequire.resolve('react-dom')).resolve('scheduler'),
        },
        bundle: true,
        write: false,
        minify: true,
        format: 'iife',
        target: 'es2022',
      }).outputFiles[0]!.text,
    ),
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'scheduler'],
    alias: [
      ...Object.entries(reactAliases).map(([find, replacement]) => ({ find, replacement })),
      // markdown-it-texmath is CommonJS and reaches KaTeX through
      // require('katex') (dist/katex.js) while MarkdownContent imports the ESM
      // build. Without one target the entry chunk carries two copies.
      { find: /^katex$/, replacement: 'katex/dist/katex.mjs' },
    ],
  },
  build: {
    // Native module imports inherit the entry's nonce. Generated preload links
    // have no nonce and cannot run under the Webview's strict script-src policy.
    modulePreload: false,
    // font-src only permits packaged resources, including very small KaTeX fonts.
    assetsInlineLimit: (filePath) => (/\.(?:woff2?|ttf)$/u.test(filePath) ? false : undefined),
    outDir: resolve(import.meta.dirname, '../extension/media'),
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        entryFileNames: 'webview.js',
        assetFileNames: (assetInfo) =>
          assetInfo.names.some((name) => name.endsWith('.css')) ? 'webview.css' : '[name][extname]',
      },
    },
  },
})
