/**
 * `build:web`: the WebChat page bundle in `dist/web/assets/`: `app.js` and `app.css`, which the
 * page loads first, and `chunk-<hash>.js` files it fetches when an answer needs them (code
 * highlighting, formulas, diagrams).
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Plugin } from 'esbuild'
import { defineConfig } from 'tsup'

const APP_DIR = dirname(fileURLToPath(import.meta.url))

/** See `web/jsx-runtime-named.ts`: a dynamic import of the JSX runtime gets its named exports. */
const namedJsxRuntime: Plugin = {
  name: 'named-jsx-runtime',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^react\/jsx-runtime$/ }, (args) =>
      args.kind === 'dynamic-import'
        ? { path: join(APP_DIR, 'web/jsx-runtime-named.ts') }
        : undefined,
    )
  },
}

export default defineConfig({
  tsconfig: 'tsconfig.bundle.json',
  entry: { app: 'web/main.tsx' },
  outDir: 'dist/web/assets',
  // Chunk names carry a content hash, so an older build's chunks would pile up beside the new ones.
  clean: true,
  format: ['esm'],
  platform: 'browser',
  target: 'esnext',
  splitting: true,
  minify: true,
  // A browser bundle: every import is bundled, whatever the package declares as a dependency.
  noExternal: [/./],
  // The brand's two typefaces are files of their own: the page's policy refuses a font from a data URL.
  loader: { '.css': 'css', '.woff2': 'file' },
  // React ships its development build unless NODE_ENV is replaced at build time.
  define: { 'process.env.NODE_ENV': '"production"' },
  esbuildPlugins: [namedJsxRuntime],
  esbuildOptions(options) {
    options.absWorkingDir = APP_DIR
    options.jsx = 'automatic'
    options.chunkNames = 'chunk-[hash]'
    options.assetNames = 'font-[hash]'
    options.mainFields = ['browser', 'module', 'main']
  },
})
