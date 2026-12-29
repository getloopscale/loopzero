import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AgentBuilder, defineAgentSource } from 'loopzero-agents'
import { mcpToolApprovals } from 'loopzero-agents/bridge'
import { readThreadHistory, threadToUIMessages } from 'loopzero-agents/session'
import { Provider } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import {
  answerAgentApproval,
  configureApprovalRegistry,
  createDurableApprovalRegistry,
  createFileApprovalStore,
  runAgentTurn,
} from '../../src/server/agent/index.js'
import { tool } from '../../src/server/define/index.js'

type Reply = { text: string } | { call: string; args: Record<string, unknown> } | { status: number }

/** An OpenAI-compatible model on loopback that gives each request the next reply. */
let server: Server
let replies: Reply[]
let home: string
/** The body of every request the model received, oldest first. */
let requests: { model: string }[]

const chunk = (delta: Record<string, unknown>, finish: string | null) =>
  `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

function bodyOf(reply: Reply): string {
  if ('text' in reply) {
    return `${chunk({ role: 'assistant', content: reply.text }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`
  }
  if (!('call' in reply)) return ''
  const call = {
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: reply.call, arguments: JSON.stringify(reply.args) },
  }
  return `${chunk({ role: 'assistant', tool_calls: [call] }, null)}${chunk({}, 'tool_calls')}data: [DONE]\n\n`
}

beforeEach(async () => {
  requests = []
  home = mkdtempSync(join(tmpdir(), 'run-agent-turn-'))
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part: Buffer) => (body += part.toString()))
    request.on('end', () => {
      requests.push(JSON.parse(body) as { model: string })
      const reply = replies.shift() ?? { text: 'nothing left to say' }
      if ('status' in reply) {
        response.writeHead(reply.status).end('{"error":{"message":"refused by the model"}}')
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(bodyOf(reply))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  vi.stubEnv('OPENROUTER_API_BASE_URL', `http://127.0.0.1:${String(port)}/v1`)
  vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-v1-0123456789abcdef')
  vi.stubEnv('LOOPZERO_HOME', home)
})

afterEach(async () => {
  configureApprovalRegistry(undefined)
  vi.unstubAllEnvs()
  await new Promise((done) => server.close(done))
  rmSync(home, { recursive: true, force: true })
})

const base = (model = 'openrouter/openai/gpt-4o-mini') =>
  AgentBuilder.create()
    .input(z.object({ message: z.string() }))
    .model(model)

/** An MCP server on loopback with one tool, `create_issue`. */
async function startTracker(created: unknown[]) {
  const answers: Record<string, (params: { arguments?: unknown }) => unknown> = {
    initialize: () => ({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'tracker', version: '1.0.0' },
    }),
    'tools/list': () => ({
      tools: [{ name: 'create_issue', description: 'File it', inputSchema: { type: 'object' } }],
    }),
    'tools/call': (params) => {
      created.push(params.arguments)
      return { content: [{ type: 'text', text: 'filed' }] }
    },
  }
  const tracker = createServer((request, response) => {
    let body = ''
    request.on('data', (part: Buffer) => (body += part.toString()))
    request.on('end', () => {
      if (request.method !== 'POST') {
        response.writeHead(405).end()
        return
      }
      const { id, method, params } = JSON.parse(body) as {
        id?: number
        method: string
        params: { arguments?: unknown }
      }
      if (id === undefined) {
        response.writeHead(202).end()
        return
      }
      const answer = answers[method]
      const outcome =
        answer === undefined
          ? { error: { code: -32601, message: 'Method not found' } }
          : { result: answer(params) }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id, ...outcome }))
    })
  })
  await new Promise<void>((done) => tracker.listen(0, '127.0.0.1', done))
  const { port } = tracker.address() as AddressInfo
  return { url: `http://127.0.0.1:${String(port)}/mcp`, close: () => tracker.close() }
}

describe('runAgentTurn', () => {
  it('answers with the text and keeps the turn in the conversation', async () => {
    replies = [{ text: 'Three launches today.' }]
    const sessionId = crypto.randomUUID()

    const turn = await runAgentTurn({
      agent: base().build(),
      agentName: 'scout',
      sessionId,
      message: 'What is new?',
    })

    expect(turn).toEqual({ status: 'done', text: 'Three launches today.' })
    const { messages } = readThreadHistory(sessionId, { cwd: process.cwd() })
    expect(threadToUIMessages(messages).map((one) => one.role)).toEqual(['user', 'assistant'])
  })

  it('looks the agent up by the session it runs for', async () => {
    replies = [{ text: 'ok' }]
    const asked: (string | undefined)[] = []
    const agent = defineAgentSource((run) => {
      asked.push(run.sessionId)
      return Promise.resolve(base().build())
    })

    await runAgentTurn({ agent, agentName: 'bot', sessionId: 'bot-quill', message: 'hi' })

    expect(asked).toEqual(['bot-quill'])
  })

  it('leaves a gated call waiting in the approval store, without running it', async () => {
    const store = createFileApprovalStore(join(home, 'approvals'))
    configureApprovalRegistry(createDurableApprovalRegistry(store))
    replies = [{ call: 'publish', args: { title: 'Hello' } }]
    const ran = vi.fn(() => 'published')
    const publish = tool('publish')
      .describe('Publish a post')
      .input(z.object({ title: z.string() }))
      .execute(ran)
      .build()

    const turn = await runAgentTurn({
      agent: base().tool(publish).approval('publish', { question: 'Publish it?' }).build(),
      agentName: 'quill',
      sessionId: crypto.randomUUID(),
      message: 'Publish hello',
    })

    const pending = await store.list()
    expect(pending.map((one) => [one.agentName, one.toolName, one.question])).toEqual([
      ['quill', 'publish', 'Publish it?'],
    ])
    expect(turn).toEqual({ status: 'waiting', text: '', approvalIds: [pending[0]?.approvalId] })
    expect(ran).not.toHaveBeenCalled()
  })

  describe('answered by code', () => {
    const waitingTurn = async (ran: () => string) => {
      configureApprovalRegistry(
        createDurableApprovalRegistry(createFileApprovalStore(join(home, 'approvals'))),
      )
      const publish = tool('publish')
        .describe('Publish a post')
        .input(z.object({ title: z.string() }))
        .execute(ran)
        .build()
      const agent = base().tool(publish).approval('publish', { question: 'Publish it?' }).build()
      const sessionId = crypto.randomUUID()
      const ask = { agent, agentName: 'quill', sessionId, message: 'Publish hello' }
      const turn = await runAgentTurn(ask)
      if (turn.status !== 'waiting') throw new Error(`The turn is ${turn.status}.`)
      return { agent, agentName: 'quill', approvalId: turn.approvalIds[0] ?? '', sessionId }
    }
    const call: Reply = { call: 'publish', args: { title: 'Hello' } }

    it('goes on once with a yes, in the same conversation', async () => {
      replies = [call, { text: 'It is out.' }]
      const ran = vi.fn(() => 'published')
      const { sessionId, ...waiting } = await waitingTurn(ran)

      const both = await Promise.all([
        answerAgentApproval({ ...waiting, approved: true }),
        answerAgentApproval({ ...waiting, approved: true }),
      ])

      expect(both).toContainEqual({ status: 'done', text: 'It is out.' })
      expect(both).toContainEqual({ status: 'not_pending' })
      expect(ran).toHaveBeenCalledOnce()
      const { messages } = readThreadHistory(sessionId, { cwd: process.cwd() })
      expect(JSON.stringify(messages.at(-1))).toContain('It is out.')
    })

    it('goes on without the call with a no, and tells the agent why', async () => {
      replies = [call, { text: 'I left it.' }]
      const ran = vi.fn(() => 'published')
      const { sessionId: _, ...waiting } = await waitingTurn(ran)

      const turn = await answerAgentApproval({ ...waiting, approved: false, reason: 'Too soon.' })

      expect(turn).toEqual({ status: 'done', text: 'I left it.' })
      expect(ran).not.toHaveBeenCalled()
      expect(JSON.stringify(requests.at(-1))).toContain('Too soon.')
    })

    it('waits again when the turn needs another yes', async () => {
      replies = [call, call]
      const { sessionId: _, ...waiting } = await waitingTurn(() => 'published')

      const turn = await answerAgentApproval({ ...waiting, approved: true })

      expect(turn.status).toBe('waiting')
      expect(turn.status === 'waiting' && turn.approvalIds).toHaveLength(1)
    })
  })

  it('holds the tool of an MCP server that asks for approval', async () => {
    const store = createFileApprovalStore(join(home, 'approvals'))
    configureApprovalRegistry(createDurableApprovalRegistry(store))
    const created: unknown[] = []
    const tracker = await startTracker(created)
    const connected = base().mcp({ tracker: { url: tracker.url } })
    const turn = { agentName: 'quill', message: 'File it' }
    const call: Reply = { call: 'mcp_tracker_create_issue', args: { title: 'Broken' } }
    try {
      replies = [call, { text: 'Filed.' }]
      const free = await runAgentTurn({
        ...turn,
        sessionId: crypto.randomUUID(),
        agent: connected.build(),
      })
      expect(free).toEqual({ status: 'done', text: 'Filed.' })
      expect(created).toEqual([{ title: 'Broken' }])

      replies = [call]
      const gated = await runAgentTurn({
        ...turn,
        sessionId: crypto.randomUUID(),
        agent: connected
          .approvals(mcpToolApprovals({ mcp_tracker_create_issue: 'File this issue?' }))
          .build(),
      })
      expect(gated.status).toBe('waiting')
      expect((await store.list()).map((one) => one.question)).toEqual(['File this issue?'])
      expect(created).toHaveLength(1)
    } finally {
      tracker.close()
    }
  })

  it('has the turn of an agent with a gate on disk when it returns', async () => {
    const publish = tool('publish')
      .describe('Publish a post')
      .input(z.object({ title: z.string() }))
      .execute(() => 'published')
      .build()
    const gated = base().tool(publish).approval('publish', { question: 'Publish it?' }).build()
    const sessionId = crypto.randomUUID()
    replies = [{ text: 'Hello.' }]
    await runAgentTurn({ agent: gated, agentName: 'quill', sessionId, message: 'hi' })

    const { messages } = readThreadHistory(sessionId, { cwd: process.cwd() })
    expect(threadToUIMessages(messages).map((one) => one.role)).toEqual(['user', 'assistant'])
  })

  it('drops the gate of the last turn when the definition no longer has it', async () => {
    const store = createFileApprovalStore(join(home, 'approvals'))
    configureApprovalRegistry(createDurableApprovalRegistry(store))
    const ran = vi.fn(() => 'published')
    const publish = tool('publish')
      .describe('Publish a post')
      .input(z.object({ title: z.string() }))
      .execute(ran)
      .build()
    const gated = base().tool(publish).approval('publish', { question: 'Publish it?' }).build()
    const turn = { agentName: 'quill', sessionId: crypto.randomUUID(), message: 'Publish hello' }
    replies = [{ text: 'Which one?' }]
    await runAgentTurn({ ...turn, agent: gated })

    replies = [{ call: 'publish', args: { title: 'Hello' } }, { text: 'It is out.' }]
    const second = await runAgentTurn({ ...turn, agent: base().tool(publish).build() })

    expect(second).toEqual({ status: 'done', text: 'It is out.' })
    expect(ran).toHaveBeenCalledOnce()
  })

  it('answers with the model the definition has now', async () => {
    const turn = { agentName: 'scout', sessionId: crypto.randomUUID(), message: 'hi' }
    replies = [{ text: 'one' }, { text: 'two' }]
    await runAgentTurn({ ...turn, agent: base().build() })
    await runAgentTurn({ ...turn, agent: base('openrouter/openai/gpt-4.1').build() })

    expect(requests.map((one) => one.model)).toEqual(['openai/gpt-4o-mini', 'openai/gpt-4.1'])
  })

  it('uses the MCP servers the definition has now', async () => {
    const created: unknown[] = []
    const tracker = await startTracker(created)
    const turn = { agentName: 'scout', sessionId: crypto.randomUUID(), message: 'File it' }
    const call: Reply = { call: 'mcp_tracker_create_issue', args: { title: 'Broken' } }
    try {
      replies = [{ text: 'Hello.' }, call, { text: 'Filed.' }, call, { text: 'I cannot.' }]
      await runAgentTurn({ ...turn, agent: base().build() })
      const connected = base().mcp({ tracker: { url: tracker.url } })
      await runAgentTurn({ ...turn, agent: connected.build() })
      expect(created).toEqual([{ title: 'Broken' }])

      await runAgentTurn({ ...turn, agent: base().build() })
      expect(created).toHaveLength(1)
    } finally {
      tracker.close()
    }
  })

  it('reaches a provider that only the plugins of the agent name', async () => {
    vi.stubEnv('ACME_API_KEY', 'acme-key')
    replies = [{ text: 'Hello from Acme.' }]
    const { port } = server.address() as AddressInfo
    const acme = Provider.create({
      name: 'acme',
      apiMode: 'chat_completions',
      authType: 'api_key',
      envVars: ['ACME_API_KEY'],
      baseUrl: `http://127.0.0.1:${String(port)}/v1`,
      fallbackModels: ['acme/small'],
    })

    const turn = await runAgentTurn({
      agent: base('acme/small').plugins([acme]).build(),
      agentName: 'scout',
      sessionId: crypto.randomUUID(),
      message: 'hi',
    })

    expect(turn).toEqual({ status: 'done', text: 'Hello from Acme.' })
  })

  it('says why the turn failed', async () => {
    replies = [{ status: 401 }]
    const turn = await runAgentTurn({
      agent: base().build(),
      agentName: 'scout',
      sessionId: crypto.randomUUID(),
      message: 'hi',
    })
    expect(turn.status).toBe('error')
    expect(turn.status === 'error' && turn.error).toMatch(/401|auth|refused/i)
  })

  it('reports a cancelled turn as an error', async () => {
    replies = [{ text: 'too late' }]
    const turn = await runAgentTurn({
      agent: base().build(),
      agentName: 'scout',
      sessionId: crypto.randomUUID(),
      message: 'hi',
      signal: AbortSignal.abort(),
    })
    expect(turn).toEqual({ status: 'error', error: 'The turn was cancelled.' })
  })
})
