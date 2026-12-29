import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'

import { createLoopZeroHandler } from 'loopzero/server/handler'
import { AgentBuilder, ContextualTool } from 'loopzero-agents'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  AgentConfigError,
  AgentConflictError,
  AgentNotActiveError,
  AgentNotFoundError,
  type AgentStoreOptions,
  createAgentStoreHandler,
  createInMemoryAgentStorage,
  defineAgentStore,
} from '../src/index.js'

const tool = (name: string) =>
  ContextualTool.of({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    handler: () => 'ok',
  })

const base = AgentBuilder.create()
  .model('openai/gpt-5.2-mini')
  .system('Never promise a refund.')
  .tool(tool('find_order'))
  .tool(tool('refund'))
  .approvals({ refund: { question: 'Refund?' } })
  .build()
const bare = AgentBuilder.create().model('openai/gpt-5.2-mini').build()

const open = (options: Partial<AgentStoreOptions> = {}) =>
  defineAgentStore({
    storage: createInMemoryAgentStorage(),
    base,
    models: ['openai/gpt-5.2'],
    ...options,
  })

describe('a stored agent served by the app', () => {
  const systems: string[] = []
  const model = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: { role: string; content: unknown }[]
      }
      systems.push(JSON.stringify(messages.filter(({ role }) => role !== 'user')))
      const choice = {
        index: 0,
        delta: { role: 'assistant', content: 'ok' },
        finish_reason: 'stop',
      }
      const chunk = { id: 's', object: 'chat.completion.chunk', created: 0, model: 'm' }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({ ...chunk, choices: [choice] })}\n\ndata: [DONE]\n\n`)
    })
  })
  beforeAll(async () => {
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
    const { port } = model.address() as AddressInfo
    vi.stubEnv('OPENAI_API_KEY', `sk-${'x'.repeat(20)}`)
    vi.stubEnv('OPENAI_API_BASE_URL', `http://127.0.0.1:${String(port)}/v1`)
  })
  afterAll(() => {
    model.close()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('activating a previous version serves its instructions on the next run without restart', async () => {
    const store = open()
    vi.stubGlobal('storeOfTheTest', store)
    const vip = { name: 'vip', content: 'Greet Ana by name.', when: [{ key: 'caller', is: 'ana' }] }
    await store.create({ id: 'support', config: { instructions: 'Answer in one line.' } })
    await store.update('support', { config: { instructions: 'Answer at length.', blocks: [vip] } })

    const handler = createLoopZeroHandler({
      projectRoot: fileURLToPath(new URL('./fixtures/app', import.meta.url)),
      subject: (request) => ({ id: request.headers.get('x-user') ?? 'bia' }),
    })
    const ask = async (user: string): Promise<string | undefined> => {
      const response = await handler(
        new Request('https://app.example/api/agents/support', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-loopzero-action': '1', 'x-user': user },
          body: JSON.stringify({ message: 'hi' }),
        }),
      )
      expect(response.status).toBe(200)
      await response.text()
      return systems.at(-1)
    }

    await store.activate('support', 2)
    const second = await ask('ana')
    expect(second).toContain('Never promise a refund.')
    expect(second).toContain('Answer at length.')
    expect(second).toContain('Greet Ana by name.')
    expect(await ask('bia')).not.toContain('Greet Ana by name.')

    await store.activate('support', 1)
    const rolledBack = await ask('ana')
    expect(rolledBack).toContain('Answer in one line.')
    expect(rolledBack).not.toContain('Answer at length.')
  })
})

describe('defineAgentStore', () => {
  it('serves nothing until a version is active, and the latest one as a draft', async () => {
    const store = open()
    await store.create({ id: 'support', config: { instructions: 'one' } })

    await expect(store.resolve('support')).rejects.toThrow(AgentNotActiveError)
    await expect(store.resolve('nobody')).rejects.toThrow(AgentNotFoundError)
    const draft = await store.resolve('support', { status: 'draft' })
    expect(draft.system).toBe('Never promise a refund.\n\none')
  })

  it('gives an agent the tools it names, with the approvals the code put on them', async () => {
    const store = open()
    const config = { instructions: 'x', model: 'openai/gpt-5.2', maxIterations: 4 }
    await store.create({ id: 'all', config })
    await store.create({ id: 'one', config: { ...config, tools: ['find_order'] } })

    const all = await store.resolve('all', { status: 'draft' })
    expect(all.tools?.map(({ name }) => name)).toEqual(['find_order', 'refund'])
    expect(Object.keys(all.approvals ?? {})).toEqual(['refund'])
    expect(all).toMatchObject({ model: 'openai/gpt-5.2', maxIterations: 4 })
    const one = await store.resolve('one', { status: 'draft' })
    expect(one.tools?.map(({ name }) => name)).toEqual(['find_order'])
    expect(one.approvals).toEqual({})
  })

  it('refuses a configuration that names what the code does not offer', async () => {
    const store = open()
    const refused = [
      { instructions: '' },
      { instructions: 'x', tools: ['drop_database'] },
      { instructions: 'x', model: 'openai/gpt-5.2-mini' },
      { instructions: 'x', maxIterations: 0 },
      { instructions: 'x', hooks: {} },
    ]
    for (const config of refused) {
      await expect(store.create({ id: 'support', config })).rejects.toThrow(AgentConfigError)
    }
    await expect(store.create({ id: 'No Spaces', config: { instructions: 'x' } })).rejects.toThrow(
      AgentConfigError,
    )
    expect(await store.list()).toEqual([])
  })

  it('takes any model when the store says so', async () => {
    const store = open({ models: 'any' })
    const config = { instructions: 'x', model: 'openrouter/some/model' }
    await store.create({ id: 'support', config })

    expect(await store.resolve('support', { status: 'draft' })).toMatchObject({
      model: 'openrouter/some/model',
    })
  })

  it('keeps the details of a version out of the run', async () => {
    const store = open({ base: bare })
    const details = { name: 'Scout', face: { colour: 'coral' } }
    await store.create({ id: 'scout', config: { instructions: 'x', details } })

    expect((await store.listVersions('scout'))[0]?.config.details).toEqual(details)
    const definition = await store.resolve('scout', { status: 'draft' })
    expect(JSON.stringify(definition)).not.toContain('Scout')
  })

  it('removes an agent', async () => {
    const store = open()
    await store.create({ id: 'support', config: { instructions: 'x' } })
    await store.remove('support')

    expect(await store.list()).toEqual([])
    await expect(store.remove('support')).rejects.toThrow(AgentNotFoundError)
  })

  it('tells a person that somebody else saved first', async () => {
    const store = open()
    const config = { instructions: 'x' }
    await store.create({ id: 'support', config })
    await store.update('support', { config, basedOn: 1 })

    await expect(store.update('support', { config, basedOn: 1 })).rejects.toThrow(
      'Version 2 of "support" was saved after version 1.',
    )
    await expect(store.create({ id: 'support', config })).rejects.toThrow(AgentConflictError)
    await expect(store.update('nobody', { config })).rejects.toThrow(AgentNotFoundError)
  })

  it('includes a block when all its conditions hold', async () => {
    const store = open({ base: bare })
    const blocks = [
      { name: 'list', content: 'LIST', when: [{ key: 'plan', is: ['pro', 'team'] }] },
      {
        name: 'both',
        content: 'BOTH',
        when: [
          { key: 'plan', is: 'pro' },
          { key: 'trial', is: null },
        ],
      },
    ]
    await store.create({ id: 'support', config: { instructions: 'x', blocks } })
    const systemWith = async (context: Record<string, unknown>) =>
      (await store.resolve('support', { status: 'draft', context })).system

    expect(await systemWith({})).toBe('x')
    expect(await systemWith({ plan: 'team' })).toBe('x\n\nLIST')
    expect(await systemWith({ plan: 'pro' })).toBe('x\n\nLIST\n\nBOTH')
    expect(await systemWith({ plan: 'pro', trial: true })).toBe('x\n\nLIST')
  })

  it('cuts the block with the lowest priority when the instructions are too long', async () => {
    const onWarn = vi.fn()
    const store = open({ base: bare, maxInstructionChars: 12, onWarn })
    const blocks = [
      { name: 'low', content: '12345678', priority: 1 },
      { name: 'high', content: 'abcdefgh', priority: 2 },
    ]
    await store.create({ id: 'support', config: { instructions: 'xx', blocks } })

    const { system } = await store.resolve('support', { status: 'draft' })

    expect(system).toBe('xx\n\nabcdefgh')
    expect(onWarn).toHaveBeenCalledWith(expect.stringContaining('"low"'))
  })
})

describe('createAgentStoreHandler', () => {
  const call = async (
    handler: (request: Request) => Promise<Response>,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const init = { method, body: body === undefined ? undefined : JSON.stringify(body) }
    const response = await handler(new Request(`https://app.example/api/agent-store${path}`, init))
    return [response.status, await response.json()] as const
  }

  it('creates, saves a version, activates it and shows the history', async () => {
    const handler = createAgentStoreHandler(open(), { author: () => 'ana' })
    const config = { instructions: 'one' }

    expect(await call(handler, 'POST', '', { id: 'support', config })).toMatchObject([
      201,
      { version: { version: 1, author: 'ana' } },
    ])
    expect(
      await call(handler, 'POST', '/support/versions', { config, basedOn: 1, note: 'again' }),
    ).toMatchObject([201, { version: { version: 2, note: 'again' } }])
    expect(await call(handler, 'POST', '/support/activate', { version: 1 })).toMatchObject([
      200,
      { agent: { activeVersion: 1, latestVersion: 2 } },
    ])
    expect(await call(handler, 'GET', '/support')).toMatchObject([
      200,
      { agent: { id: 'support' }, versions: [{ version: 2 }, { version: 1 }] },
    ])
    expect(await call(handler, 'GET', '')).toMatchObject([
      200,
      {
        agents: [{ id: 'support' }],
        offers: { tools: ['find_order', 'refund'], models: ['openai/gpt-5.2'] },
      },
    ])
  })

  it('says why it refused', async () => {
    const handler = createAgentStoreHandler(open())
    const config = { instructions: 'x' }
    await call(handler, 'POST', '', { id: 'support', config })
    const refusals = [
      [['GET', '/nobody'], 404, 'AGENT_NOT_FOUND'],
      [['POST', '/support/activate', { version: 9 }], 404, 'AGENT_NOT_FOUND'],
      [['POST', '', { id: 'support', config }], 409, 'AGENT_CONFLICT'],
      [['POST', '', { id: 'x', config, author: 'eve' }], 400, 'AGENT_CONFIG_INVALID'],
      [['POST', '/support/versions'], 400, 'AGENT_CONFIG_INVALID'],
      [['DELETE', '/support'], 404, 'NOT_FOUND'],
      [['GET', 's'], 404, 'NOT_FOUND'],
    ] as const
    for (const [[method, path, body], status, code] of refusals) {
      expect(await call(handler, method, path, body)).toMatchObject([status, { error: { code } }])
    }
  })
})
