/** `loopzero-next`: an app's agents as a Next.js route handler. */

import { createLoopZeroHandler, type LoopZeroHandlerOptions } from 'loopzero/server/handler'

/** Options of {@link loopzeroRoutes}. */
export interface LoopZeroNextOptions extends Omit<LoopZeroHandlerOptions, 'projectRoot'> {
  /** The directory holding `agents/`. Omitted ⇒ the directory Next runs in. */
  readonly projectRoot?: string
}

type RouteHandler = (request: Request) => Promise<Response>

/** The methods an agent's routes answer, to export from a `route.ts`. */
export interface LoopZeroRoutes {
  readonly GET: RouteHandler
  readonly POST: RouteHandler
  readonly PUT: RouteHandler
  readonly OPTIONS: RouteHandler
}

/**
 * The route handlers that serve the agents in `<projectRoot>/agents`. Export them from
 * `app/api/agents/[...path]/route.ts`; with another `prefix`, from the folder it names.
 */
export function loopzeroRoutes(options: LoopZeroNextOptions = {}): LoopZeroRoutes {
  const handler = createLoopZeroHandler({ projectRoot: process.cwd(), ...options })
  const serve: RouteHandler = (request) => handler(request)
  return { GET: serve, POST: serve, PUT: serve, OPTIONS: serve }
}

/** The parts of a Next configuration {@link withLoopZero} adds to. */
export interface NextConfigPart {
  serverExternalPackages?: string[]
  outputFileTracingIncludes?: Record<string, string[]>
}

/**
 * A Next configuration under which agents load: the LoopZero packages stay out of the bundle,
 * because they import the agent files at run time, and those files are part of a traced output.
 */
export function withLoopZero<Config extends object>(
  // Its own type, not `NextConfig`: importing that one brings in Next's global types.
  config: Config & NextConfigPart,
  options: { readonly agentsDir?: string } = {},
): Config & NextConfigPart {
  const external = ['loopzero', 'loopzero-agents', 'loopzero-sdk', 'loopzero-sdk-tools']
  const traced = config.outputFileTracingIncludes ?? {}
  return {
    ...config,
    serverExternalPackages: [...new Set([...(config.serverExternalPackages ?? []), ...external])],
    outputFileTracingIncludes: {
      ...traced,
      '/**': [...(traced['/**'] ?? []), `./${options.agentsDir ?? 'agents'}/**/*`],
    },
  }
}
