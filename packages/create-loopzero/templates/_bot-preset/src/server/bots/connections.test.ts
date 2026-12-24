import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'connections-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// Loading the packages behind these modules takes seconds, which no single test should pay for.
await import('./telegram.js')

// The folder is read when the module loads, so every test loads the modules again with its own.
let apps: typeof import('./apps.js')
let team: typeof import('./team.js')
let telegram: typeof import('./telegram.js')

/** An app that speaks MCP and lists `offered`, to whoever sends the token. */
let tracker: Server
let offered: string[]
let url: string

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('BOTS_DATA_DIR', mkdtempSync(join(root, 'data-')))
  apps = await import('./apps.js')
  team = await import('./team.js')
  telegram = await import('./telegram.js')

  offered = ['create_issue', 'search']
  tracker = createServer((request, response) => {
    let body = ''
    request.on('data', (part: Buffer) => (body += part.toString()))
    request.on('end', () => {
      if (request.method !== 'POST') {
        response.writeHead(405).end()
        return
      }
      if (request.headers.authorization !== 'Bearer s3cret') {
        response.writeHead(403).end()
        return
      }
      const { id, method } = JSON.parse(body) as { id?: number; method: string }
      if (id === undefined) {
        response.writeHead(202).end()
        return
      }
      const results: Record<string, unknown> = {
        initialize: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'tracker', version: '1.0.0' },
        },
        'tools/list': {
          tools: offered.map((name) => ({
            name,
            description: '',
            inputSchema: { type: 'object' },
          })),
        },
      }
      const result = results[method]
      const outcome = result ? { result } : { error: { code: -32601, message: 'Not found' } }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id, ...outcome }))
    })
  })
  await new Promise<void>((done) => tracker.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(tracker.address() as AddressInfo).port}/mcp`
})
afterEach(() => tracker.close())

const quill = async () => (await team.findBot('quill'))!
const connect = () => apps.connectApp('quill', { name: 'My Tracker', url, token: 's3cret' })

describe('the apps of a bot', () => {
  it('asks before every tool until the owner says otherwise', async () => {
    await connect()
    const before = await apps.appAccessOf(await quill())
    expect(Object.keys(before.approvals)).toEqual([
      'mcp_my-tracker_create_issue',
      'mcp_my-tracker_search',
    ])

    await apps.setAppAsks('quill', 'my-tracker', false)
    expect((await apps.appAccessOf(await quill())).approvals).toEqual({})
  })

  it('offers a tool the app added later only after the owner looks again', async () => {
    await connect()
    offered.push('delete_project')
    const included = async () =>
      (await apps.appAccessOf(await quill())).servers['my-tracker']?.tools?.include
    expect(await included()).toEqual(['create_issue', 'search'])

    await apps.refreshApp('quill', 'my-tracker')
    expect(await included()).toEqual(['create_issue', 'search', 'delete_project'])
  })

  it('never offers a tool whose approval could not be asked for', async () => {
    offered = ['search', 'x'.repeat(64)]
    await connect()
    expect((await apps.appsOf('quill'))[0]?.tools).toEqual(['search'])
  })

  it('keeps the token away from the screen and the app away from the other bots', async () => {
    await connect()
    expect(JSON.stringify(await apps.appsOf('quill'))).not.toContain('s3cret')
    expect(await apps.appsOf('scout')).toEqual([])
  })

  it('keeps nothing of an app that does not answer', async () => {
    const refused = apps.connectApp('quill', { name: 'Tracker', url, token: 'wrong' })
    await expect(refused).rejects.toThrow(/Tracker did not answer/)
    expect(await apps.appsOf('quill')).toEqual([])
  })
})

describe('a message in Telegram', () => {
  const message = (text: string, sender: string, type: 'dm' | 'group' = 'dm') =>
    ({
      platform: 'telegram',
      text,
      sender: { id: sender },
      channel: { id: '9', type },
    }) as MessageEvent

  it('gets an answer when it is from the owner', async () => {
    const said = await telegram.answerTo('quill', '42', message('/start', '42'))
    expect(said).toMatch(/^Quill here/)
  })

  it.each([
    ['a stranger', message('hi', '7')],
    ['a group the owner is in', message('hi', '42', 'group')],
  ])('gets none from %s', async (_who, event) => {
    expect(await telegram.answerTo('quill', '42', event)).toBeUndefined()
  })

  it('gets only the id of the sender while there is no owner', async () => {
    expect(await telegram.answerTo('quill', '', message('hi', '7'))).toContain('id is 7')
  })
})
