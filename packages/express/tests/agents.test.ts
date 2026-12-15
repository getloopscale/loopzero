import { createServer } from 'node:http'

import express, { type Request } from 'express'
import { expect, it } from 'vitest'

import {
  callerOf,
  describeAgentsInAHost,
  hostOf,
  PREFIX,
  PROJECT_ROOT,
  type Host,
} from '../../loopzero/tests/helpers/agents-in-a-host.js'
import { loopzeroAgents } from '../src/index.js'

function start(parseFirst: boolean): Promise<Host> {
  const app = express()
  if (parseFirst) app.use(express.json())
  app.use((_req, res, next) => {
    res.setHeader('x-from-host', 'yes')
    next()
  })
  app.use(
    loopzeroAgents<Request>({
      projectRoot: PROJECT_ROOT,
      prefix: PREFIX,
      subject: (req) => callerOf(req.get('x-user')),
    }),
  )
  app.get('/health', (_req, res) => {
    res.send('ok')
  })
  return hostOf(createServer(app))
}

describeAgentsInAHost('express', () => start(false))
describeAgentsInAHost('express after express.json()', () => start(true))

it("leaves the host's own routes alone and keeps the headers it set", async () => {
  const host = await start(false)
  expect(await (await host.ask('/health')).text()).toBe('ok')
  const missing = await host.ask(`${PREFIX}/nobody`)
  expect([missing.status, missing.headers.get('x-from-host')]).toEqual([404, 'yes'])
  await host.close()
})
