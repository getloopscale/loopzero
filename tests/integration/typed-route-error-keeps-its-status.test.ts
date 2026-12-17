import type { IncomingMessage, ServerResponse } from 'node:http'

import { describe, expect, it, vi } from 'vitest'

import { route } from '../../packages/loopzero/src/server/define/index.js'
import { executeRoute } from '../../packages/loopzero/src/server/http/execute.js'
import { LoopZeroError, NotFoundError } from '../../packages/loopzero/src/server/http/index.js'
import type { ServerRouteNode } from '../../packages/loopzero/src/server/scan/match.js'

/**
 * A route built with `route()` that throws a typed error answers with that error's status and code,
 * on the path `loopzero dev`, `loopzero start` and the deploy adapters share.
 */

function request(): IncomingMessage {
  return {
    method: 'GET',
    url: '/api/thing',
    headers: { host: 'localhost:3000' },
    on: vi.fn(),
  } as unknown as IncomingMessage
}

interface Answer {
  status: number
  body: { error: { code: string; message: string; requestId?: string } }
}

/** Run a GET route whose handler throws `thrown`, and read what the client receives. */
async function answerTo(thrown: unknown): Promise<Answer> {
  let status = 0
  let body = ''
  const res = {
    writeHead: vi.fn((code: number) => {
      status = code
    }),
    write: vi.fn(),
    end: vi.fn((chunk?: string) => {
      if (chunk !== undefined) body = chunk
    }),
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    setHeader: vi.fn(),
    getHeader: vi.fn(),
  } as unknown as ServerResponse
  const GET = route()
    .policy('public')
    .handler(() => {
      throw thrown
    })
    .build()
  const node: ServerRouteNode = {
    filePath: '/thing',
    routePath: '/api/thing',
    pattern: /^\/api\/thing$/,
    paramNames: [],
  }

  await executeRoute({
    route: node,
    method: 'GET',
    params: {},
    req: request(),
    res,
    loadModule: () => Promise.resolve({ GET }),
    requestId: 'req-1',
  })

  return { status, body: JSON.parse(body) as Answer['body'] }
}

describe('a typed error thrown in a route', () => {
  it('answers 409 with code CONFLICT for a LoopZeroError CONFLICT', async () => {
    const answer = await answerTo(new LoopZeroError({ code: 'CONFLICT', message: 'already taken' }))

    expect(answer.status).toBe(409)
    expect(answer.body.error).toMatchObject({
      code: 'CONFLICT',
      message: 'already taken',
      requestId: 'req-1',
    })
  })

  it('answers 404 with code NOT_FOUND for a NotFoundError', async () => {
    const answer = await answerTo(new NotFoundError('no such video'))

    expect(answer.status).toBe(404)
    expect(answer.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'no such video' })
  })

  it('answers 500 with code INTERNAL_ERROR for a plain Error', async () => {
    const answer = await answerTo(new Error('boom'))

    expect(answer.status).toBe(500)
    expect(answer.body.error.code).toBe('INTERNAL_ERROR')
  })
})
