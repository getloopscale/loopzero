/* eslint-disable security/detect-non-literal-fs-filename --
 * config() hook extraction (T2.6 / M6). Reads `app/<file>` candidates +
 * loopZeroSrcDir composition (build-time literals).
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { buildServicesProxyConfig, type ServicesConfig } from '../services/index.js'

interface ConfigHookCtx {
  projectRoot: string
  loopZeroSrcDir: string
  services: ServicesConfig | undefined
  optimizeDepsInclude: string[]
}

/**
 * Builds the partial Vite config returned from `loopZeroPlugin.config()`.
 * Pure extraction — `optimizeDeps.force: true` (workspace iteration
 * coherence), `server.watch.ignored` (ENOSPC prevention), and the
 * `resolve.alias` cascade with order-matters comment all preserved.
 */
export function runConfigHook(ctx: ConfigHookCtx): Record<string, unknown> {
  // Detect whether we're running from source (.ts) or compiled dist (.js)
  const ext = existsSync(resolve(ctx.loopZeroSrcDir, 'index.ts')) ? '.ts' : '.js'

  // Perf: warm up the app's critical-path files so Vite transforms them
  // before the browser asks. Cuts the visible LCP when these files
  // import heavy barrels (LoopZeroUI).
  const warmupClientFiles: string[] = []
  for (const candidate of ['app/layout.tsx', 'app/page.tsx', 'app/page.jsx']) {
    const full = resolve(ctx.projectRoot, candidate)
    if (existsSync(full)) warmupClientFiles.push(`./${candidate}`)
  }

  // Wave 2 completion T1.1 — translate `services: {}` into Vite proxy.
  // Empty services → empty record → Vite proxy unaffected.
  const servicesProxy =
    ctx.services && Object.keys(ctx.services).length > 0
      ? buildServicesProxyConfig(ctx.services)
      : undefined

  // T7.1 dogfood fix — workspace-linked packages change frequently as
  // we iterate. Vite's pre-bundler caches by lockfile hash, NOT source-
  // content hash; when the workspace dist updates but the lockfile
  // doesn't, the cache serves stale bundles. Setting `force: true`
  // always re-optimizes on boot — slower cold-start but cache-coherent
  // across workspace iter.
  return {
    envPrefix: 'LOOPZERO_PUBLIC_',
    optimizeDeps: {
      ...(ctx.optimizeDepsInclude.length > 0 ? { include: ctx.optimizeDepsInclude } : {}),
      force: true,
    },
    server: {
      ...(warmupClientFiles.length > 0 ? { warmup: { clientFiles: warmupClientFiles } } : {}),
      ...(servicesProxy !== undefined ? { proxy: servicesProxy } : {}),
      // Skip watching gitignored heavy dirs to avoid ENOSPC (inotify watcher
      // exhaustion), loopzero's own generated output, and local SQLite data.
      // #121: a DB write (`.data/app.db` + `-wal`/`-shm`) on every agent turn /
      // request must NOT trigger a full page reload — that "blinks" the screen
      // and tears down the in-flight agent stream.
      watch: {
        ignored: [
          '**/references/**',
          '**/.loopzero/**',
          '**/dist/**',
          '**/node_modules/**',
          '**/.data/**',
          '**/*.db',
          '**/*.db-wal',
          '**/*.db-shm',
          '**/*.sqlite',
          '**/*.sqlite-journal',
        ],
      },
    },
    resolve: {
      // B-228 — one module instance per package, or two React contexts reach the client and the
      // one `RouterProvider` filled is not the one `useLocation()` reads. The alias list below is
      // what creates the condition: its catch-all maps any unlisted `loopzero/*` subpath to
      // WORKSPACE SOURCE, whose own bare `react-router` import then resolves against the
      // workspace's node_modules while the app's entry resolves against its own. Measured
      // 2026-09-20: 7.18.2 and 7.18.4 both reached one bundle, and React Router's ErrorBoundary
      // replaced the whole tree with "Unexpected Application Error!".
      //
      // React and react-dom carry the same hazard by the same route — two React instances would
      // produce this class of defect with a different symptom — so all four are named rather than
      // the one that was caught.
      dedupe: ['react-router', 'react-router/dom', 'react', 'react-dom'],
      alias: [
        // Order still matters — first match wins — but the entries below are
        // EXACT (#377). A Vite alias whose `find` is a string matches by prefix,
        // and every replacement here points at a FILE, so the old string form
        // rewrote `loopzero/client/core` into `…/client/index.ts/core` and the
        // build died with ENOTDIR. It did that for every subpath nobody had
        // listed, which made the failure open-ended rather than a typo.
        {
          find: /^loopzero\/server$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `server/index${ext}`),
        },
        {
          find: /^loopzero\/client$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `client/index${ext}`),
        },
        {
          // T2.1 (M5 lonely folders) moved the source from
          // `react-query/index.ts` into `client/react-query.ts` (sibling of
          // `client/index.ts`). The package.json export `./react-query`
          // still points at the build artifact `./dist/react-query/index.{js,d.ts}`,
          // but the dev-time source alias must follow the new location.
          find: /^loopzero\/react-query$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `client/react-query${ext}`),
        },
        {
          find: /^loopzero\/vite-plugin$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `vite-plugin/index${ext}`),
        },
        {
          find: /^loopzero\/adapters\/web-shim$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `adapters/web-shim${ext}`),
        },
        {
          find: /^loopzero\/adapters\/ws-shim$/u,
          replacement: resolve(ctx.loopZeroSrcDir, `adapters/ws-shim${ext}`),
        },
        // T1.2 — devtools entry (DEV only; tree-shaken in build).
        // Source layout: src/devtools/dom/entry.tsx (has /dom/ segment)
        // Dist layout:   dist/devtools/entry.js    (tsup flattens /dom/)
        {
          find: /^loopzero\/devtools\/entry$/u,
          replacement: resolve(
            ctx.loopZeroSrcDir,
            ext === '.ts' ? 'devtools/dom/entry.tsx' : 'devtools/entry.js',
          ),
        },
        // Everything else under the package, by one rule rather than a list that
        // has to grow with the exports map. The source layout mirrors the
        // subpath, so `loopzero/cache` is `<src>/cache` and Vite's own extension
        // resolution finds the file. The two entries above that do NOT mirror it
        // — react-query moved to a sibling, devtools' source carries a `/dom/`
        // segment the dist flattens — are matched before this and keep their
        // mapping.
        { find: /^loopzero\/(.+)$/u, replacement: resolve(ctx.loopZeroSrcDir, '$1') },
        // Exact, so a package merely NAMED like ours — `loopzero-anything` — is
        // left alone. The prefix form ate those too.
        { find: /^loopzero$/u, replacement: resolve(ctx.loopZeroSrcDir, `index${ext}`) },
      ],
    },
  }
}
