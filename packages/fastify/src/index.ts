/** `loopzero-fastify`: an app's agents as a Fastify plugin. */

import { Readable } from 'node:stream'

import type { FastifyPluginCallback, FastifyRequest } from 'fastify'
import { createLoopZeroHandler, type LoopZeroHandlerOptions } from 'loopzero/server/handler'

/** The caller, as `subject` returns it. */
export type AgentCaller = Awaited<ReturnType<NonNullable<LoopZeroHandlerOptions['subject']>>>

/** Options of {@link loopzeroAgents}. */
export interface LoopZeroFastifyOptions extends Omit<LoopZeroHandlerOptions, 'subject'> {
  /**
   * Who is asking, from what your own hooks left on the request. Called at most once per request,
   * and only when an agent's policy needs it. Omitted ⇒ everybody is anonymous.
   */
  readonly subject?: (request: FastifyRequest) => AgentCaller | Promise<AgentCaller>
}

function webRequest(request: FastifyRequest): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  const url = `${request.protocol}://${request.headers.host ?? 'localhost'}${request.url}`
  const { method, body } = request
  // The plugin's parser hands the payload over unread.
  if (!(body instanceof Readable)) return new Request(url, { method, headers })
  const init = { method, headers, body: Readable.toWeb(body), duplex: 'half' }
  return new Request(url, init as RequestInit)
}

/**
 * A plugin that serves the agents in `<projectRoot>/agents` under `prefix`. Register it on the app
 * itself, without a Fastify prefix: agent cards and OAuth metadata live under `/.well-known`.
 */
export function loopzeroAgents(options: LoopZeroFastifyOptions): FastifyPluginCallback {
  const { subject, ...rest } = options
  const handler = createLoopZeroHandler(rest)
  return (app, _options, done) => {
    // Inside this plugin only: the body goes to the agent's route as it came.
    app.removeAllContentTypeParsers()
    app.addContentTypeParser('*', (_request, payload, parsed) => {
      parsed(null, payload)
    })
    const paths = [
      `${handler.prefix}/*`,
      `/.well-known/oauth-protected-resource${handler.prefix}/*`,
      '/.well-known/:agent/agent-card.json',
    ]
    for (const url of paths) {
      app.route({
        method: ['GET', 'POST', 'PUT', 'OPTIONS'],
        url,
        handler: (request) =>
          handler(
            webRequest(request),
            subject === undefined ? {} : { subject: () => subject(request) },
          ),
      })
    }
    done()
  }
}
