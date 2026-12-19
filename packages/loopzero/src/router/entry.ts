import type { LoopZeroUIFonts, LoopZeroUITheme } from '../core/contracts/loopzero-ui-theme.js'

interface EntryClientOptions {
  loopZeroUI?: {
    fonts?: LoopZeroUIFonts
    // Imported rather than restated. This union was spelled out here, in entry-server.ts and in
    // the config schema, and all three drifted from the themes loopzero-ui actually ships.
    theme?: LoopZeroUITheme
  }
}

/**
 * The module the client entry imports first: it turns zod jitless. zod 4 probes for `eval` with
 * `new Function` the first time it builds an object schema; the default CSP refuses it, and the
 * browser files a `script-src` report on every page load (#937). A statement in the entry's body
 * runs after every module the entry imports, and `loopzero-ui` and the pages build schemas while
 * they are imported (#88), so the call lives in a module ES evaluation runs before all of them.
 * `zod` is a required peer of `loopzero`, so this is the instance the page uses.
 */
export const ZOD_JITLESS_ID = '/@loopzero/zod-jitless'
export const RESOLVED_ZOD_JITLESS_ID = '\0@loopzero/zod-jitless'

/** The source of {@link ZOD_JITLESS_ID}. */
export function generateZodJitless(): string {
  return [`import { config } from 'zod'`, ``, `config({ jitless: true })`].join('\n')
}

export function generateEntryClient(ssr?: boolean, opts: EntryClientOptions = {}): string {
  const rootMethod = ssr ? 'hydrateRoot' : 'createRoot'

  // T2.2 — LoopZeroUI CSS imports (client-only; EC-2: NEVER in entry-server)
  // T2.3 — Wrap RouterProvider in <LoopZeroUIProvider>
  const loopZeroUIImports: string[] = []
  if (opts.loopZeroUI) {
    loopZeroUIImports.push(
      `// T2.2 — LoopZeroUI CSS auto-injected (config.ui)`,
      `import 'loopzero-ui/styles.css'`,
    )
    const fontsModule = opts.loopZeroUI.fonts === 'cdn' ? 'fonts-cdn.css' : 'fonts.css'
    loopZeroUIImports.push(
      `import 'loopzero-ui/${fontsModule}'`,
      `// T2.3 — LoopZeroUIProvider auto-wraps RouterProvider`,
      `import { LoopZeroUIProvider } from 'loopzero-ui'`,
    )
  }

  const theme = opts.loopZeroUI?.theme ?? 'loopscale'
  // Build the React tree: when loopZeroUI enabled, RouterProvider sits inside
  // LoopZeroUIProvider; otherwise RouterProvider is the top-level child.
  const routerTree = opts.loopZeroUI
    ? `React.createElement(LoopZeroUIProvider, { theme: { defaultTheme: '${theme}' } },\n      React.createElement(Suspense, { fallback: null },\n        React.createElement(RouterProvider, { router })\n      )\n    )`
    : `React.createElement(Suspense, { fallback: null },\n      React.createElement(RouterProvider, { router })\n    )`

  const renderCall = ssr
    ? `  ${rootMethod}(el,\n    ${routerTree}\n  )`
    : `  ${rootMethod}(el).render(\n    ${routerTree}\n  )`

  // SSR hydration: <StaticRouterProvider hydrate> emits
  // `<script>window.__staticRouterHydrationData = …</script>` into the
  // server HTML. The browser router MUST receive this so it continues
  // from the server's state instead of re-fetching everything.
  //
  // Without `hydrationData`, `createBrowserRouter` boots from scratch,
  // React detects a DOM mismatch with the SSR-rendered HTML, and
  // hydration silently falls back to client-only render — every
  // `onClick` handler attached during hydration is lost. The page
  // looks fine but is "dead HTML".
  const hydrationLine = ssr
    ? `const router = createBrowserRouter(routes, { hydrationData: window.__staticRouterHydrationData })`
    : `const router = createBrowserRouter(routes)`

  // Phase 4 — Code-splitting + matchRoutes safeguard (EC-3).
  //
  // SSR mode: pages are React.lazy()-wrapped in the manifest. If we render
  // before the matched route's module is loaded, React.lazy throws a
  // promise, the outer Suspense fires its fallback (null), and the SSR
  // DOM is wiped before hydration → onClick handlers die.
  //
  // The fix:
  //   1. matchRoutes(routes, location.pathname) on the client to discover
  //      which routes actually render at this URL. Using the client matcher
  //      (not a server hint) avoids URL-drift races: SSR may have prepared
  //      /foo while a browser auto-redirect now points at /bar.
  //   2. Look up each matched route's path in __loopZeroPreloadMap and call
  //      the import() factory. Browsers cache modules by URL — when
  //      React.lazy fires its own import() during render, it gets the
  //      cached promise instantly.
  //   3. Promise.all with a 1500ms timeout. On slow networks we'd rather
  //      lose hydration on ONE request than hang the page forever. The
  //      fallback path proceeds to hydrate anyway — React.lazy will then
  //      Suspense its fallback as usual.
  const preloadBlock = ssr
    ? [
        `// Phase 4 — preload matched-route modules before hydrate (EC-3 safeguard)`,
        `const __loopZeroMatches = matchRoutes(routes, window.location.pathname) ?? []`,
        `// Absolute paths, rebuilt from the match chain — see __loopZeroPreloadPathsFor. Looking up`,
        `// \`m.route.path\` directly finds nothing for any nested route, so this preload silently`,
        `// did nothing until getloopscale/loopzero#323.`,
        `const __loopZeroPreloadPaths = __loopZeroPreloadPathsFor(__loopZeroMatches)`,
        `const __loopZeroPreloadPromise = Promise.all(`,
        `  __loopZeroPreloadPaths.map((p) => __loopZeroPreloadMap[p]().catch((err) => { console.error('[loopzero] preload failed', p, err); return null }))`,
        `)`,
        `const __loopZeroTimeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 1500))`,
        `await Promise.race([__loopZeroPreloadPromise, __loopZeroTimeout])`,
        '',
      ]
    : []

  // The hydrate/render call needs to live inside an async IIFE when we
  // await preloads. In CSR-only mode we keep the existing synchronous
  // block for backward compat.
  const renderBlock = ssr
    ? [
        `if (el) {`,
        `  ;(async () => {`,
        ...preloadBlock.map((l) => '    ' + l),
        renderCall,
        `  })()`,
        `}`,
      ]
    : [`if (el) {`, renderCall, `}`]

  const manifestImports = ssr
    ? `import { routes, __loopZeroPreloadMap, __loopZeroPreloadPathsFor } from '/@loopzero/route-manifest'`
    : `import { routes } from '/@loopzero/route-manifest'`

  const reactRouterImports = ssr
    ? `import { createBrowserRouter, RouterProvider, matchRoutes } from 'react-router'`
    : `import { createBrowserRouter, RouterProvider } from 'react-router'`

  return [
    // First, so zod is jitless before any module below runs (#88). See ZOD_JITLESS_ID.
    `import '${ZOD_JITLESS_ID}'`,
    `import React, { Suspense } from 'react'`,
    `import { ${rootMethod} } from 'react-dom/client'`,
    reactRouterImports,
    manifestImports,
    `// T1.3 — side-effect import sets globalThis.__LOOPZERO_TRANSFORMER__ for loopZeroFetch`,
    `import '/@loopzero/runtime-config'`,
    ...loopZeroUIImports,
    ``,
    hydrationLine,
    `const el = document.getElementById('root')`,
    ...renderBlock,
  ].join('\n')
}
