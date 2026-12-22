/**
 * getloopscale/loopzero#180 — another framework's A2A client talks to a LoopZero agent over A2A
 * protocol 1.0: it discovers the agent from its card, streams a turn, and resumes a task that paused
 * for a decision (`input-required`), both when the paused turn waits in this process and when it was
 * recorded in a durable approval store and the app was rebuilt.
 *
 * The client is the official `@a2a-js/sdk` client over real HTTP on loopback. Nothing on the server
 * is mocked: the real `loopzero-sdk` runs the loop against an OpenAI-compatible stub model, and
 * every step between the tool and the wire is production code.
 */
import 'reflect-metadata'

import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import {
  AgentCard,
  generateAgentCardSignature,
  Role,
  TaskState,
  verifyAgentCardSignature,
  type Message,
  type StreamResponse,
  type Task,
} from '@a2a-js/sdk'
import { ClientFactory, type Client } from '@a2a-js/sdk/client'
import type { CustomTool } from 'loopzero-sdk'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import { configureApprovalRegistry } from '../../packages/loopzero/src/server/agent/approval-registry.js'
import {
  createDurableApprovalRegistry,
  createFileApprovalStore,
} from '../../packages/loopzero/src/server/agent/approval-store.js'
import { configureA2A } from '../../packages/loopzero/src/server/agent/a2a-route.js'
import { mountAgent } from '../../packages/loopzero/src/server/agent/mount-agent.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../packages/loopzero/src/server/agent/serve-aux-routes.js'

const API_KEY = `sk-${'x'.repeat(20)}`

function chunk(delta: object, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

function callTool(name: string, args: object): string {
  const call = {
    index: 0,
    id: `call_${name}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
  return chunk({ role: 'assistant', tool_calls: [call] }, null) + chunk({}, 'tool_calls')
}

/** What the model was sent, one entry per request, newest last. */
const modelInputs: string[] = []

/** Calls the tool the user names, then answers with what the tool returned. */
function modelStub(): Server {
  return createServer((req, res) => {
    let raw = ''
    req.on('data', (data: Buffer) => (raw += data.toString()))
    req.on('end', () => {
      const body = JSON.parse(raw) as { messages: { role: string; content: unknown }[] }
      modelInputs.push(JSON.stringify(body.messages))
      const last = body.messages.at(-1)
      const asked = JSON.stringify(body.messages.filter((m) => m.role === 'user'))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      let reply: string
      if (last?.role === 'tool') {
        reply =
          chunk({ role: 'assistant', content: `done: ${JSON.stringify(last.content)}` }, null) +
          chunk({}, 'stop')
      } else if (asked.includes('pick')) {
        reply = callTool('pick_date', { event: 'launch' })
      } else if (asked.includes('send')) {
        reply = callTool('send_email', { to: 'team' })
      } else {
        reply =
          chunk({ role: 'assistant', content: 'Hello ' }, null) +
          chunk({ content: 'from LoopZero' }, null) +
          chunk({}, 'stop')
      }
      res.end(`${reply}data: [DONE]\n\n`)
    })
  })
}

const pickDate: CustomTool = {
  name: 'pick_date',
  description: 'Pick a date for an event',
  inputSchema: { type: 'object', properties: { event: { type: 'string' } } },
  resumeSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  handler: (_input, ctx) => {
    if (ctx?.resumeData !== undefined)
      return `date set to ${(ctx.resumeData as { date: string }).date}`
    if (ctx?.suspend === undefined) throw new Error('this run cannot pause a call')
    return ctx.suspend({ question: 'Which date for the launch?' })
  },
}

const sendEmail: CustomTool = {
  name: 'send_email',
  description: 'Send an email',
  inputSchema: { type: 'object', properties: { to: { type: 'string' } } },
  handler: () => 'email sent',
}

/** A fresh module value each call: the app is rebuilt between requests. */
const buildApp = () => ({
  default: defineAgent({
    model: 'openai/stub',
    system: 'plan',
    tools: [pickDate, sendEmail],
    approvals: { send_email: { question: 'Send the email?' } },
  }),
})

const stub = modelStub()
const home = mkdtempSync(join(tmpdir(), 'a2a-client-home-'))
const dirs: string[] = []
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'a2a-client-'))
  dirs.push(dir)
  return dir
}

let app: Server
let baseUrl = ''

/** The agent's run route, mounted as the dev and start servers mount it, then the aux routes. */
async function respond(
  route: Awaited<ReturnType<typeof matchAgentAuxRoute>>,
  request: Request,
  deps: Parameters<typeof serveMatchedAuxRoute>[2],
): Promise<Response> {
  if (route !== null) return serveMatchedAuxRoute(route, request, deps)
  if (new URL(request.url).pathname !== '/api/agents/chat')
    return new Response(null, { status: 404 })
  return mountAgent(buildApp(), request, API_KEY, {
    agentName: 'chat',
    ...(deps.resolveSubject === undefined ? {} : { resolveSubject: deps.resolveSubject }),
  })
}

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const request = new Request(`${baseUrl}${req.url ?? '/'}`, {
    method: req.method,
    headers: req.headers as Record<string, string>,
    body: req.method === 'GET' ? undefined : (Readable.toWeb(req) as ReadableStream),
    duplex: 'half',
  } as RequestInit)
  const deps = {
    agents: [{ name: 'chat', filePath: 'agents/chat.ts', agentPath: '/api/agents/chat' }],
    loadModule: () => Promise.resolve(buildApp()),
    baseUrl,
    // The default a served app runs with: a machine client sends no CSRF header.
    csrfMode: 'strict' as const,
    resolveApiKey: () => API_KEY,
    // The app's identity: a test header names the caller; without it the caller is anonymous.
    resolveSubject: () => {
      const user = request.headers.get('x-test-user')
      return Promise.resolve(user === null ? null : { id: user })
    },
  }
  const route = await matchAgentAuxRoute(request.method, new URL(request.url).pathname, deps)
  const response = await respond(route, request, deps)
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (response.body !== null) for await (const part of response.body) res.write(part)
  res.end()
}

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('LOOPZERO_HOME', home)
  vi.stubEnv('OPENAI_API_KEY', API_KEY)
  vi.stubEnv(
    'OPENAI_API_BASE_URL',
    `http://127.0.0.1:${String((stub.address() as AddressInfo).port)}/v1`,
  )
  app = createServer((req, res) => void serve(req, res))
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${String((app.address() as AddressInfo).port)}`
})
afterAll(() => {
  stub.close()
  app.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})
afterEach(() => {
  configureApprovalRegistry(undefined)
  configureA2A({})
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function userMessage(
  parts: Message['parts'],
  ids: { taskId?: string; contextId?: string } = {},
): Message {
  return {
    messageId: crypto.randomUUID(),
    contextId: ids.contextId ?? '',
    taskId: ids.taskId ?? '',
    role: Role.ROLE_USER,
    parts,
    metadata: {},
    extensions: [],
    referenceTaskIds: [],
  }
}

const text = (value: string): Message['parts'][number] => ({
  content: { $case: 'text', value },
  metadata: undefined,
  filename: '',
  mediaType: 'text/plain',
})
const data = (value: unknown): Message['parts'][number] => ({
  content: { $case: 'data', value },
  metadata: undefined,
  filename: '',
  mediaType: 'application/json',
})

async function client(): Promise<Client> {
  return new ClientFactory().createFromUrl(baseUrl, '/.well-known/chat/agent-card.json')
}

/** Every event of a streamed send, and the task state it ended in. */
async function stream(
  c: Client,
  message: Message,
): Promise<{
  events: StreamResponse[]
  last: TaskState | undefined
  taskId: string
  contextId: string
  artifactText: string
  statusMessage: Message | undefined
}> {
  const events: StreamResponse[] = []
  let last: TaskState | undefined
  let taskId = ''
  let contextId = ''
  let artifactText = ''
  let statusMessage: Message | undefined
  for await (const event of c.sendMessageStream({ message, tenant: '', metadata: {} } as never)) {
    events.push(event as StreamResponse)
    const payload = (event as StreamResponse).payload
    if (payload?.$case === 'task') {
      taskId = payload.value.id
      contextId = payload.value.contextId
    } else if (payload?.$case === 'statusUpdate') {
      last = payload.value.status?.state
      statusMessage = payload.value.status?.message
    } else if (payload?.$case === 'artifactUpdate') {
      for (const p of payload.value.artifact?.parts ?? [])
        if (p.content?.$case === 'text') artifactText += p.content.value
    }
  }
  return { events, last, taskId, contextId, artifactText, statusMessage }
}

function pendingIn(
  message: Message | undefined,
): { approvalId: string; question?: string; suspendedPayload?: unknown }[] {
  for (const p of message?.parts ?? []) {
    if (p.content?.$case === 'data') {
      const value = p.content.value as { pendingApprovals?: { approvalId: string }[] }
      if (Array.isArray(value.pendingApprovals)) return value.pendingApprovals
    }
  }
  return []
}

describe('an A2A client from another framework, against a LoopZero agent', () => {
  it('finds the agent from its 1.0 card and streams a turn to completion', async () => {
    const c = await client()
    const turn = await stream(c, userMessage([text('hello')]))
    expect(turn.last).toBe(TaskState.TASK_STATE_COMPLETED)
    expect(turn.artifactText).toBe('Hello from LoopZero')
    const stored: Task = await c.getTask({ id: turn.taskId, historyLength: 0, tenant: '' } as never)
    expect(stored.status?.state).toBe(TaskState.TASK_STATE_COMPLETED)
  })

  it('resumes a task that paused in this process for an approval', async () => {
    const c = await client()
    const paused = await stream(c, userMessage([text('send the report')]))
    expect(paused.last).toBe(TaskState.TASK_STATE_INPUT_REQUIRED)
    const [pending] = pendingIn(paused.statusMessage)
    expect(pending?.question).toBe('Send the email?')

    const resumed = await stream(
      c,
      userMessage(
        [data({ toolDecisions: [{ approvalId: pending!.approvalId, approved: true }] })],
        {
          taskId: paused.taskId,
          contextId: paused.contextId,
        },
      ),
    )
    expect(resumed.last).toBe(TaskState.TASK_STATE_COMPLETED)
    expect(resumed.artifactText).toContain('email sent')
  })

  it('resumes a task whose paused tool was recorded durably, after the app is rebuilt', async () => {
    configureApprovalRegistry(createDurableApprovalRegistry(createFileApprovalStore(tmp())))
    const c = await client()
    const paused = await stream(c, userMessage([text('pick the launch date')]))
    expect(paused.last).toBe(TaskState.TASK_STATE_INPUT_REQUIRED)
    const [pending] = pendingIn(paused.statusMessage)
    expect(pending?.suspendedPayload).toEqual({ question: 'Which date for the launch?' })

    const resumed = await stream(
      c,
      userMessage(
        [
          data({
            toolDecisions: [
              { approvalId: pending!.approvalId, approved: true, payload: { date: '2027-01-15' } },
            ],
          }),
        ],
        { taskId: paused.taskId, contextId: paused.contextId },
      ),
    )
    expect(resumed.last).toBe(TaskState.TASK_STATE_COMPLETED)
    expect(resumed.artifactText).toContain('date set to 2027-01-15')
  })

  it('keeps a task waiting when a follow-up does not answer its pending call', async () => {
    const c = await client()
    const paused = await stream(c, userMessage([text('send the report')]))
    const [pending] = pendingIn(paused.statusMessage)

    const answered = await stream(
      c,
      userMessage([text('yes please')], { taskId: paused.taskId, contextId: paused.contextId }),
    )

    expect(answered.last).toBe(TaskState.TASK_STATE_INPUT_REQUIRED)
    expect(pendingIn(answered.statusMessage)[0]?.approvalId).toBe(pending?.approvalId)
    const stored: Task = await c.getTask({
      id: paused.taskId,
      historyLength: 0,
      tenant: '',
    } as never)
    expect(stored.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED)
  })

  it('tells a follow-up that does not answer the pending call what to send', async () => {
    const c = await client()
    const paused = await stream(c, userMessage([text('send the report')]))

    const answered = await stream(
      c,
      userMessage([text('yes please')], { taskId: paused.taskId, contextId: paused.contextId }),
    )

    const said = answered.statusMessage?.parts.find((p) => p.content?.$case === 'text')
    expect(said?.content?.$case === 'text' ? said.content.value : '').toMatch(/toolDecisions/)
  })

  it('does not show one caller of a public agent the task of another', async () => {
    const rpc = async (user: string, method: string, params: unknown) => {
      const res = await fetch(`${baseUrl}/api/agents/chat/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'a2a-version': '1.0', 'x-test-user': user },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return (await res.json()) as { result?: { task?: { id: string } }; error?: unknown }
    }
    const sent = await rpc('alice', 'SendMessage', {
      message: { messageId: crypto.randomUUID(), role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    })
    const taskId = sent.result?.task?.id ?? ''

    const asBob = await rpc('bob', 'GetTask', { id: taskId })
    const asAlice = await rpc('alice', 'GetTask', { id: taskId })

    expect([asBob.error !== undefined, asAlice.result !== undefined]).toEqual([true, true])
  })

  it('keeps the conversation of a context to the caller who started it', async () => {
    const send = async (user: string, words: string, contextId: string) => {
      const res = await fetch(`${baseUrl}/api/agents/chat/a2a`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'a2a-version': '1.0', 'x-test-user': user },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'SendMessage',
          params: {
            message: {
              messageId: crypto.randomUUID(),
              contextId,
              role: 'ROLE_USER',
              parts: [{ text: words }],
            },
          },
        }),
      })
      await res.text()
      return modelInputs.at(-1) ?? ''
    }
    const contextId = `shared-${crypto.randomUUID()}`
    await send('alice', 'my pin is 4711', contextId)

    const bobSees = await send('bob', 'what was said before?', contextId)
    const aliceSees = await send('alice', 'and now?', contextId)

    // Bob gets a conversation of his own; Alice keeps hers, without Bob's words in it.
    expect([
      bobSees.includes('4711'),
      aliceSees.includes('4711'),
      aliceSees.includes('said before'),
    ]).toEqual([false, true, false])
  })

  it("refuses the session of an A2A context on the agent's run and thread routes", async () => {
    // The session behind a context is derived from the caller and the context id, so anyone who
    // knows both could name it; only the A2A route may open one.
    const a2aSession = `a2a-${'0'.repeat(40)}`
    const post = (path: string, body: object) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-loopzero-action': '1',
          'x-test-user': 'bob',
        },
        body: JSON.stringify(body),
      })
    const before = modelInputs.length

    const run = await post('/api/agents/chat', { message: 'what was said?', sessionId: a2aSession })
    const thread = await post(`/api/agents/chat/threads/${a2aSession}/message`, { message: 'hi' })
    const plain = await post('/api/agents/chat', { message: 'hello', sessionId: 'mine-1' })
    await Promise.all([run.text(), thread.text(), plain.text()])

    expect([run.status, thread.status, plain.status, modelInputs.length - before]).toEqual([
      400, 400, 200, 1,
    ])
  })

  it('refuses a cross-site browser request that lacks the CSRF header', async () => {
    const res = await fetch(`${baseUrl}/api/agents/chat/a2a`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'a2a-version': '1.0',
        origin: 'https://elsewhere.example',
        'sec-fetch-site': 'cross-site',
        'x-test-user': 'alice',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'hi' }] } },
      }),
    })

    expect(res.status).toBe(403)
  })

  it('answers a browser request from the same origin that sends the CSRF header', async () => {
    const res = await fetch(`${baseUrl}/api/agents/chat/a2a`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'a2a-version': '1.0',
        origin: baseUrl,
        'sec-fetch-site': 'same-origin',
        'x-loopzero-action': '1',
        'x-test-user': 'alice',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: { message: { messageId: 'm2', role: 'ROLE_USER', parts: [{ text: 'hi' }] } },
      }),
    })
    const body = (await res.json()) as { result?: { task?: { id: string } } }

    expect([res.status, typeof body.result?.task?.id]).toEqual([200, 'string'])
  })

  it('serves a card the client can verify when the app signs its cards', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    configureA2A({
      signCard: generateAgentCardSignature(privateKey, { alg: 'ES256', kid: 'app', typ: 'JOSE' }),
    })

    const res = await fetch(`${baseUrl}/.well-known/chat/agent-card.json`)
    const card = AgentCard.fromJSON(await res.json())

    await expect(
      verifyAgentCardSignature(() => Promise.resolve(publicKey))(card),
    ).resolves.toBeUndefined()
  })
})
