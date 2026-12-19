/* eslint-disable security/detect-non-literal-fs-filename --
 * Node deploy adapter — derives all write paths from the trusted `cwd`
 * (CLI argument). The `node_modules/.loopzero/docker-compose.yml` +
 * `node_modules/.loopzero/Caddyfile` outputs use a fixed sub-path. Build-time tool, no HTTP input.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { build as viteBuild } from 'vite'

import { BUILD_OUTPUT_DIR } from '../config/build-output.js'
import type { LoopZeroConfig } from '../config/schema.js'
import { generateCaddyfile, generateComposeYaml, readManifest } from '../services/index.js'

import type { AdapterBuildContext, DeployAdapter } from './types.js'

export const nodeAdapter: DeployAdapter = {
  name: 'node',
  // #382 — no handler is emitted here: the bundle runs the framework's own
  // Node server, whose writer calls res.write() per chunk
  // (server/http/execute.ts, via node-web-adapter.ts).
  streamsResponses: true,
  // Read from `cli/commands/start/index.ts`: the executor context carries
  // rateLimiter, csrfMode, disallowed, transformer and pluginRunner, and
  // `request-handler.ts` applies the security headers and, since #409, the CORS
  // handler. `cors` used to be absent here for an honest reason -- `loopzero start`
  // contained no CORS handling at all, and only the Vite dev server did, so an app
  // that worked cross-origin in development stopped working when this command served it.
  // #367 — `loopzero start` has always served agents (`cli/commands/start/handlers.ts`
  // `tryServeAgent`); it was the ONLY thing that did. Declared here so the capability is stated
  // rather than inferred from the fact that it is the default target.
  servesAgents: true,
  appliesConfig: [
    'rateLimit',
    'csrf',
    'disallowed',
    'serialization',
    'plugins',
    'securityHeaders',
    'cors',
    // #1009 — `loopzero start` passes `jobs.backend` to every file route as `ctx.queue`.
    'jobs',
    // #1071 — `loopzero start` serves `/__loopzero/ready` from the `ready` probe and the jobs backend.
    'ready',
  ],
  // B-257 — a long-lived process: the in-process counter survives between requests.
  enforcesRateLimit: 'always',

  async build(config: LoopZeroConfig, cwd: string, ctx?: AdapterBuildContext): Promise<void> {
    // T1.1 (architecture-cleanup) — Vite plugin composition is INJECTED via `ctx.makeVitePlugins`.
    // The CLI (which already imports both `adapters/*` and `vite-plugin/*`) composes the
    // Plugin[] and passes it in, eliminating the previous `adapters → vite-plugin` edge
    // (CRITICAL layering inversion per ADR-0001 v2; fixed by ADR-0001 v3).
    if (!ctx?.makeVitePlugins) {
      throw new Error(
        '[adapter-node] build requires ctx.makeVitePlugins (CLI must inject the Vite plugin factory). ' +
          'This is a framework-internal invariant — see ADR-0001 v3.',
      )
    }

    // Client build — `await` per ADR-0001 v3.1: makeVitePlugins may return
    // a Promise (loopzero build uses loopZeroPluginAsync to wire the full chain
    // including @loopzero/actions virtual module).
    await viteBuild({
      root: cwd,
      plugins: await ctx.makeVitePlugins({
        root: cwd,
        ssr: config.ssr,
        // The client build carries it too: the flag reaches the route manifest, whose pages
        // stay `React.lazy` for the browser — and lazy is what makes React suspend at all.
        ssrStreaming: config.ssrStreaming,
      }),
      build: {
        outDir: `${BUILD_OUTPUT_DIR}/client`,
        emptyOutDir: true,
      },
      logLevel: 'info',
    })

    // SSR build (only when ssr: true)
    if (config.ssr) {
      // eslint-disable-next-line no-console -- CLI build progress
      console.log('\n  Building SSR...\n')
      await viteBuild({
        root: cwd,
        plugins: await ctx.makeVitePlugins({
          root: cwd,
          ssr: true,
          ssrStreaming: config.ssrStreaming,
        }),
        build: {
          ssr: true,
          outDir: `${BUILD_OUTPUT_DIR}/server`,
          emptyOutDir: true,
          rollupOptions: {
            input: '/@loopzero/entry-server',
          },
        },
        logLevel: 'info',
      })
    }

    // Wave 2 (T2.1) — when polyglot services are declared, emit a
    // LoopScaleCloud-shaped docker-compose harness + Caddyfile (with W3C
    // traceparent propagation via Caddy 2.11+ `tracing` directive).
    // Empty manifest → no emission (Wave 1 BC preserved).
    const manifest = readManifest(cwd)
    if (manifest && manifest.services.length > 0) {
      const yaml = generateComposeYaml(manifest, { webPort: config.port })
      const caddyfile = generateCaddyfile(manifest, {
        port: config.port,
        webHost: 'web',
      })
      writeFileSync(join(cwd, BUILD_OUTPUT_DIR, 'docker-compose.yml'), yaml)
      writeFileSync(join(cwd, BUILD_OUTPUT_DIR, 'Caddyfile'), caddyfile)
      // eslint-disable-next-line no-console -- CLI build progress
      console.log(
        `  ✓ LoopScaleCloud-shaped harness: ${BUILD_OUTPUT_DIR}/docker-compose.yml + Caddyfile ` +
          `(${String(manifest.services.length)} service(s))`,
      )
    }
  },
}
