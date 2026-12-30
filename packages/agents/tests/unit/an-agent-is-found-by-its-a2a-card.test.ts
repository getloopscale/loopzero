/**
 * An assistant of any product is reached by its card. The servers here are the package's own, and
 * one written by hand in the shape of the answers OpenClaw documents
 * (https://docs.openclaw.ai/channels/a2a, read 2026-12-30).
 */
import { describe, expect, it, vi } from 'vitest'

import { createA2ATool } from '../../src/a2a/a2a-client.js'
import { createA2AJsonRpcHandler } from '../../src/a2a/a2a-json-rpc-handler.js'
import {
  A2ACardNotFoundError,
  A2AUnauthorizedError,
  findA2AAgent,
} from '../../src/a2a/a2a-remote-agent.js'
import { buildAgentCard } from '../../src/a2a/agent-card.js'

const TOKEN = 'the-token'
const HOME = 'http://assistant.test:18789'

interface RpcRequest {
  id: string
  method: string
  params: { id?: string; message?: { parts: { text?: string }[] } }
}

/** An assistant that speaks 1.0 and answers with `states`, one for the request and one for each poll. */
function assistant(
  states: { state: string; answer?: string; status?: string }[],
  cardUrl = `${HOME}/a2a/v1`,
) {
  const seen: { url: string; authorization: string | null; method?: string }[] = []
  let turn = 0
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const authorization = new Headers(init?.headers).get('authorization')
    if (url === `${HOME}/.well-known/agent-card.json`) {
      seen.push({ url, authorization })
      return Response.json({
        name: 'Molty',
        description: 'A personal assistant',
        version: '1.0.0',
        supportedInterfaces: [{ url: cardUrl, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
        capabilities: { streaming: false, pushNotifications: false },
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [],
      })
    }
    if (init?.method !== 'POST') return new Response('Not found', { status: 404 })
    const { id, method, params } = JSON.parse(String(init.body)) as RpcRequest
    seen.push({ url, authorization, method })
    if (authorization !== `Bearer ${TOKEN}`) return new Response('Unauthorized', { status: 401 })
    if (method === 'GetTask' && params.id !== 'task-1') {
      return Response.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32001, message: 'Task not found' },
      })
    }
    const now = states[Math.min(turn++, states.length - 1)]!
    const part = (text: string) => ({ parts: [{ text }] })
    const task = {
      id: 'task-1',
      contextId: 'context-1',
      status: {
        state: now.state,
        timestamp: '2026-01-01T12:00:00.000Z',
        ...(now.status === undefined
          ? {}
          : { message: { messageId: 'm', role: 'ROLE_AGENT', ...part(now.status) } }),
      },
      artifacts: now.answer === undefined ? [] : [{ artifactId: 'a', ...part(now.answer) }],
      history: [],
    }
    return Response.json({ jsonrpc: '2.0', id, result: method === 'GetTask' ? task : { task } })
  })
  return { fetchImpl: fetchImpl as unknown as typeof fetch, seen }
}

const find = (fetchImpl: typeof fetch, address = HOME, bearer = TOKEN) =>
  findA2AAgent({ address, auth: { bearer }, fetchImpl })

describe('findA2AAgent', () => {
  it('asks an agent that speaks 1.0 and brings its answer', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_COMPLETED', answer: 'Three meetings.' }])
    const agent = await find(fetchImpl)
    expect(agent).toMatchObject({ name: 'Molty', description: 'A personal assistant' })
    await expect(agent.ask('What is on today?')).resolves.toBe('Three meetings.')
  })

  it('waits for a task that is still working', async () => {
    const { fetchImpl, seen } = assistant([
      { state: 'TASK_STATE_WORKING' },
      { state: 'TASK_STATE_WORKING' },
      { state: 'TASK_STATE_COMPLETED', answer: 'Done now.' },
    ])
    await expect((await find(fetchImpl)).ask('Take your time')).resolves.toBe('Done now.')
    expect(seen.map(({ method }) => method)).toEqual([
      undefined,
      'SendMessage',
      'GetTask',
      'GetTask',
    ])
  })

  it('stops waiting when the caller gives up', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_WORKING' }])
    const agent = await find(fetchImpl)
    await expect(agent.ask('Forever', AbortSignal.timeout(50))).rejects.toThrow(/timeout/)
  })

  it('brings back a question of the agent as its answer', async () => {
    const { fetchImpl } = assistant([
      { state: 'TASK_STATE_INPUT_REQUIRED', status: 'Which calendar?' },
    ])
    await expect((await find(fetchImpl)).ask('Book it')).resolves.toBe('Which calendar?')
  })

  it('rejects with the reason of a task that failed', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_FAILED', status: 'Agent run failed' }])
    await expect((await find(fetchImpl)).ask('Try')).rejects.toThrow(
      'the task ended as failed: Agent run failed',
    )
  })

  // Hermes answers this to the first message after it starts (observed 2026-12-30).
  it('does not take a finished task with no text for an answer', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_COMPLETED' }])
    await expect((await find(fetchImpl)).ask('Try')).rejects.toThrow('it answered nothing')
  })

  it('checks the credential without starting work', async () => {
    const { fetchImpl, seen } = assistant([{ state: 'TASK_STATE_COMPLETED', answer: 'x' }])
    await expect((await find(fetchImpl)).checkAccess()).resolves.toBeUndefined()
    await expect((await find(fetchImpl, HOME, 'wrong')).checkAccess()).rejects.toThrow(
      A2AUnauthorizedError,
    )
    expect(seen.map(({ method }) => method)).not.toContain('SendMessage')
  })

  it('sends the credential only to the address it was given', async () => {
    const { fetchImpl, seen } = assistant(
      [{ state: 'TASK_STATE_COMPLETED', answer: 'Here.' }],
      'https://elsewhere.test/a2a/v1',
    )
    await expect((await find(fetchImpl)).ask('Hello')).resolves.toBe('Here.')
    expect(seen).toEqual([
      { url: `${HOME}/.well-known/agent-card.json`, authorization: null },
      { url: `${HOME}/a2a/v1`, authorization: `Bearer ${TOKEN}`, method: 'SendMessage' },
    ])
  })

  it('finds the card of the origin from the address of the endpoint', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_COMPLETED', answer: 'Yes.' }])
    const agent = await find(fetchImpl, `${HOME}/a2a/v1`)
    await expect(agent.ask('There?')).resolves.toBe('Yes.')
  })

  it('says that nothing at the address is an agent', async () => {
    const nothing = vi.fn(async () => new Response('Hello', { status: 404 }))
    await expect(find(nothing as unknown as typeof fetch)).rejects.toThrow(A2ACardNotFoundError)
  })

  it('asks an agent that still speaks 0.3', async () => {
    const handle = createA2AJsonRpcHandler({
      authorize: (authorization) => authorization === `Bearer ${TOKEN}`,
      respond: (text) => Promise.resolve(`Heard: ${text}`),
      maxBodyBytes: 10_000,
      timeoutMs: 5_000,
    })
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(String(input), init)
      return request.method === 'GET'
        ? Response.json(buildAgentCard({ name: 'loopclaw', route: '/a2a', baseUrl: HOME }))
        : handle(request)
    }
    const agent = await find(fetchImpl as typeof fetch)
    await expect(agent.checkAccess()).resolves.toBeUndefined()
    await expect(agent.ask('hi')).resolves.toBe('Heard: hi')
    await expect(
      (await find(fetchImpl as typeof fetch, HOME, 'wrong')).checkAccess(),
    ).rejects.toThrow(A2AUnauthorizedError)
  })
})

describe("createA2ATool with protocol 'a2a'", () => {
  const tool = (fetchImpl: typeof fetch, bearer = TOKEN) =>
    createA2ATool({
      name: 'ask_molty',
      description: 'Ask Molty',
      url: HOME,
      auth: { bearer },
      protocol: 'a2a',
      timeoutMs: 5_000,
      fetchImpl,
    })

  it('answers with what the agent said', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_COMPLETED', answer: 'Three.' }])
    await expect(tool(fetchImpl).handler({ message: 'How many?' })).resolves.toBe('Three.')
  })

  it('names the tool when the agent refuses it', async () => {
    const { fetchImpl } = assistant([{ state: 'TASK_STATE_COMPLETED' }])
    await expect(tool(fetchImpl, 'wrong').handler({ message: 'Hi' })).rejects.toThrow(
      /A2A call to "ask_molty" failed: .*does not accept this credential/,
    )
  })
})
