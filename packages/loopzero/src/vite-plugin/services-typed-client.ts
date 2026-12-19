/**
 * Vite plugin (T3.1) — generates a typed TS client from each service's
 * OpenAPI URL using `@hey-api/openapi-ts` (soft dep — graceful skip when
 * not installed; warns on failure).
 *
 * Dev-only (`apply: 'serve'`). Fire-and-forget — never blocks dev startup.
 *
 * D3: best-effort, warn-only. Generator failure must NEVER crash dev.
 */
import { resolve } from 'node:path'

import type { Plugin } from 'vite'

import { generateTypedClient, type ServicesConfig } from '../services/index.js'

interface ServicesTypedClientPluginOptions {
  cwd: string
  services: ServicesConfig
}

interface ServicesClientsOptions extends ServicesTypedClientPluginOptions {
  /** Receives each generator message. Generation is best-effort, so nothing here is an error. */
  log: (msg: string) => void
}

/**
 * Generate `<cwd>/clients/<name>.ts` for every service that declares an `openapi` URL and return
 * the files written. The spec is fetched from the running service, so a service that is not up is
 * skipped with a message rather than failing. The dev plugin and `loopzero types` share this.
 */
export async function emitServicesClients(opts: ServicesClientsOptions): Promise<string[]> {
  const outputDir = resolve(opts.cwd, 'clients')
  const results = await Promise.all(
    Object.entries(opts.services).map(([name, def]) => {
      if (!def.openapi) return Promise.resolve(undefined)
      return generateTypedClient({
        service: {
          name,
          runtime: def.runtime,
          port: def.port,
          proxy: def.proxy,
          dev: def.dev,
          start: def.start,
          healthcheck: def.healthcheck,
          cors: def.cors,
          passSetCookie: def.passSetCookie,
          openapi: def.openapi,
          ...(def.build !== undefined ? { build: def.build } : {}),
          ...(def.env !== undefined ? { env: def.env } : {}),
          ...(def.dependsOn !== undefined ? { dependsOn: def.dependsOn } : {}),
        },
        outputDir,
        log: (_level, msg) => {
          opts.log(msg)
        },
      })
    }),
  )
  return results.flatMap((result) =>
    result?.generated === true && result.outputFile !== undefined ? [result.outputFile] : [],
  )
}

export function servicesTypedClientPlugin(opts: ServicesTypedClientPluginOptions): Plugin {
  return {
    name: 'loopzero:services-typed-client',
    apply: 'serve', // dev-only; never runs in build
    configureServer() {
      // EC-5: ordering — services-typed-client fires AFTER orchestrateDev's
      // healthcheck-gated readiness (orchestrateDev is awaited synchronously
      // in cli/commands/dev.ts BEFORE createServer, so by the time Vite's
      // configureServer hook fires, services are healthy).
      void emitServicesClients({
        ...opts,
        // Use console.warn unconditionally: eslint disallows console.log
        // in source code; warn is appropriate for "best-effort with skip"
        // semantics of this plugin.
        log: (msg) => {
          console.warn(`[services-typed-client] ${msg}`)
        },
      })
    },
  }
}
