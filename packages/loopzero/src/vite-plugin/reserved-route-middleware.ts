import type { IncomingMessage, ServerResponse } from 'node:http'

import { type ReservedRoutes, serveReservedRoute } from '../server/define/health-route.js'

/**
 * Connect middleware for the dev server that answers `/__loopzero/health` and `/__loopzero/ready` the way
 * `loopzero start` does, and passes every other request on. Under `loopzero dev` both paths used to
 * reach the SPA fallback and return `index.html` with a 200 (getloopscale/loopzero#1071).
 */
export function createReservedRouteMiddleware(
  routes: ReservedRoutes,
): (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void {
  const serve = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ): Promise<void> => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      const reserved = await serveReservedRoute(pathname, routes)
      if (reserved === null) {
        next()
        return
      }
      res.statusCode = reserved.status
      res.setHeader('Content-Type', 'application/json')
      const token = process.env.LOOPZERO_TEST_READY_TOKEN
      // Only the test helper sets the token: it proves this child, not a foreign listener, answered.
      if (token !== undefined && pathname === '/__loopzero/ready') {
        res.setHeader('x-loopzero-ready-token', token)
      }
      res.end(JSON.stringify(reserved.body))
    } catch (err) {
      // A readiness probe that throws is a 503 inside `serveReservedRoute`; reaching here is a fault
      // in the route itself, handed to Vite's error middleware rather than dropped.
      next(err)
    }
  }
  return (req, res, next) => {
    void serve(req, res, next)
  }
}
