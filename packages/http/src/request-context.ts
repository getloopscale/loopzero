/**
 * Request Context — per-request state via AsyncLocalStorage.
 *
 * Per-request context carried through async work via AsyncLocalStorage.
 * Eliminates prop drilling — any code in the request path can access
 * the current request without receiving it as a parameter.
 *
 * Usage:
 *   import { getRequestContext } from '@getloopscale/loopzero-http'
 *   const { request, pathname, method, params } = getRequestContext()
 *
 * The context is populated by LoopZeroApp.handleRequest() and available
 * to guards, interceptors, filters, controllers, agents, and tools.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export interface LoopZeroRequestContext {
  /** The raw Web Standard Request object. */
  request: Request
  /** URL pathname (e.g., '/api/tasks'). */
  pathname: string
  /** HTTP method (e.g., 'GET', 'POST'). */
  method: string
  /** Route params extracted from URL (e.g., { id: '42' }). */
  params: Record<string, string>
  /** Matched controller or agent class name (if resolved). */
  handler?: string
  /** Request start time (ms). */
  startedAt: number
}

const storage = new AsyncLocalStorage<LoopZeroRequestContext>()

/**
 * Get the current request context.
 *
 * @throws Error if called outside a request (e.g., at module load time).
 *
 * @example
 * ```typescript
 * import { getRequestContext } from '@getloopscale/loopzero-http'
 *
 * class AuthGuard {
 *   canActivate() {
 *     const { request } = getRequestContext()
 *     return request.headers.get('authorization') !== null
 *   }
 * }
 * ```
 */
export function getRequestContext(): LoopZeroRequestContext {
  const ctx = storage.getStore()
  if (!ctx) {
    throw new Error(
      'getRequestContext() called outside a request. ' +
        'This function is only available inside LoopZeroApp request handlers ' +
        '(controllers, guards, interceptors, filters, agents).',
    )
  }
  return ctx
}

/**
 * Try to get the current request context, or null if not in a request.
 * Useful for code that may run both inside and outside requests.
 */
export function tryGetRequestContext(): LoopZeroRequestContext | null {
  return storage.getStore() ?? null
}

/**
 * Run a function within a request context.
 * Used internally by LoopZeroApp — not part of public API.
 * @internal
 */
export async function runWithRequestContext<T>(
  ctx: LoopZeroRequestContext,
  fn: () => T | Promise<T>,
): Promise<T> {
  return storage.run(ctx, fn)
}
