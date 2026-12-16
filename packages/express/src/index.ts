/** `loopzero-express`: an app's agents as an Express middleware. */

import type { IncomingMessage, ServerResponse } from 'node:http'

import { createLoopZeroHandler, type LoopZeroHandlerOptions } from 'loopzero/server/handler'

/** What the middleware reads of an Express request; a Connect one has the first two. */
export interface ExpressLikeRequest extends IncomingMessage {
  readonly originalUrl?: string
  readonly body?: unknown
  readonly protocol?: string
}

/** The caller, as `subject` returns it. */
export type AgentCaller = Awaited<ReturnType<NonNullable<LoopZeroHandlerOptions['subject']>>>

/** Options of {@link loopzeroAgents}. */
export interface LoopZeroExpressOptions<Req extends ExpressLikeRequest> extends Omit<
  LoopZeroHandlerOptions,
  'subject'
> {
  /**
   * Who is asking, from what your own middlewares left on the request. Called at most once per
   * request, and only when an agent's policy needs it. Omitted ⇒ everybody is anonymous.
   */
  readonly subject?: (req: Req) => AgentCaller | Promise<AgentCaller>
}

function urlOf(req: ExpressLikeRequest): string {
  const host = req.headers.host ?? 'localhost'
  return `${req.protocol ?? 'http'}://${host}${req.originalUrl ?? req.url ?? '/'}`
}

/**
 * A middleware that serves the agents in `<projectRoot>/agents` and passes every other request on.
 * Mount it at the root of the app: `prefix` says where the agents are.
 */
export function loopzeroAgents<Req extends ExpressLikeRequest = ExpressLikeRequest>(
  options: LoopZeroExpressOptions<Req>,
): (req: Req, res: ServerResponse, next: (error?: unknown) => void) => void {
  const { subject, ...rest } = options
  const handler = createLoopZeroHandler(rest)
  return (req, res, next) => {
    if (!handler.owns((req.originalUrl ?? req.url ?? '/').split('?')[0])) {
      next()
      return
    }
    handler
      .serveNode(req, res, {
        url: urlOf(req),
        // A body parser that ran first drained the stream and left the body here.
        ...(req.readableEnded && req.body !== undefined ? { parsedBody: req.body } : {}),
        ...(subject === undefined ? {} : { subject: () => subject(req) }),
      })
      .catch(next)
  }
}
