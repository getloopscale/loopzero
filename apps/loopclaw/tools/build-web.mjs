/**
 * `build:web`: bundle the WebChat page into `dist/web/assets/`, one esbuild call (plan D4): `app.js`
 * and `app.css`, which the page loads first, and `chunk-<hash>.js` files it fetches when an answer
 * needs them (code highlighting, formulas, diagrams). Fails when the first load exceeds the page's
 * budget (NFR-003).
 */
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const APP_DIR = fileURLToPath(new URL('..', import.meta.url))
const OUT_DIR = 'dist/web/assets'
/** 3 MiB: the budget the plan sets for the page, measured on the two files it loads first. */
const BUDGET_BYTES = 3_145_728

// Chunk names carry a content hash, so an older build's chunks would pile up beside the new ones.
rmSync(join(APP_DIR, OUT_DIR), { recursive: true, force: true })

/** See `web/jsx-runtime-named.ts`: a dynamic import of the JSX runtime gets its named exports. */
const namedJsxRuntime = {
  name: 'named-jsx-runtime',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^react\/jsx-runtime$/ }, (args) =>
      args.kind === 'dynamic-import'
        ? { path: join(APP_DIR, 'web/jsx-runtime-named.ts') }
        : undefined,
    )
  },
}

await build({
  absWorkingDir: APP_DIR,
  entryPoints: ['web/main.tsx'],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  outdir: OUT_DIR,
  entryNames: 'app',
  splitting: true,
  chunkNames: 'chunk-[hash]',
  // The brand's two typefaces are files of their own: the page's policy refuses a font from a data URL.
  loader: { '.css': 'css', '.woff2': 'file' },
  assetNames: 'font-[hash]',
  plugins: [namedJsxRuntime],
  // React ships its development build unless NODE_ENV is replaced at build time.
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
})

const bytes = ['app.js', 'app.css'].reduce(
  (total, name) => total + statSync(join(APP_DIR, OUT_DIR, name)).size,
  0,
)
if (bytes > BUDGET_BYTES) {
  process.stderr.write(
    `build:web: the first load is ${bytes} bytes, over the ${BUDGET_BYTES}-byte budget\n`,
  )
  process.exit(1)
}
const chunks = readdirSync(join(APP_DIR, OUT_DIR)).filter((name) => name.startsWith('chunk-'))
process.stdout.write(
  `build:web: ${OUT_DIR}/app.js and app.css, ${bytes} bytes on first load, and ${chunks.length} lazy chunks\n`,
)
