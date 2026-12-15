import Fastify from 'fastify'
import { expect, it } from 'vitest'

import {
  callerOf,
  describeAgentsInAHost,
  PREFIX,
  PROJECT_ROOT,
  type Host,
} from '../../loopzero/tests/helpers/agents-in-a-host.js'
import { loopzeroAgents } from '../src/index.js'

async function start(): Promise<Host> {
  const app = Fastify()
  app.addHook('onRequest', (_request, reply, done) => {
    void reply.header('x-from-host', 'yes')
    done()
  })
  app.post('/echo', (request) => request.body)
  await app.register(
    loopzeroAgents({
      projectRoot: PROJECT_ROOT,
      prefix: PREFIX,
      subject: (request) => callerOf(request.headers['x-user']),
    }),
  )
  const origin = await app.listen({ port: 0, host: '127.0.0.1' })
  return { ask: (path, init) => fetch(`${origin}${path}`, init), close: () => app.close() }
}

describeAgentsInAHost('fastify', start)

it("leaves the host's own body parser alone and keeps the headers it set", async () => {
  const host = await start()
  const echoed = await host.ask('/echo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"a":1}',
  })
  expect(await echoed.json()).toEqual({ a: 1 })
  const missing = await host.ask(`${PREFIX}/nobody`)
  expect([missing.status, missing.headers.get('x-from-host')]).toEqual([404, 'yes'])
  await host.close()
})
