import { AgentCard, Role, TaskState } from '@a2a-js/sdk'
import { AgentEvent, type AgentExecutor } from '@a2a-js/sdk/server'
import { describe, expect, it } from 'vitest'

import { a2aCardResponse, buildA2ACard, type BuildA2ACardOptions } from '../../src/a2a/a2a-card.js'
import { createA2AServer } from '../../src/a2a/a2a-server.js'

const cardOptions: BuildA2ACardOptions = { name: 'echo', url: 'http://localhost/a2a' }

/** Completes every task with the text it was sent. */
const echo: AgentExecutor = {
  execute(ctx, bus) {
    const said = ctx.userMessage.parts
      .map((p) => (p.content?.$case === 'text' ? p.content.value : ''))
      .join('')
    bus.publish(
      AgentEvent.task({
        id: ctx.taskId,
        contextId: ctx.contextId,
        status: {
          state: TaskState.TASK_STATE_SUBMITTED,
          timestamp: new Date().toISOString(),
          message: undefined,
        },
        artifacts: [],
        history: [ctx.userMessage],
        metadata: {},
      }),
    )
    bus.publish(
      AgentEvent.statusUpdate({
        taskId: ctx.taskId,
        contextId: ctx.contextId,
        status: {
          state: TaskState.TASK_STATE_COMPLETED,
          timestamp: new Date().toISOString(),
          message: {
            messageId: 'm-out',
            contextId: ctx.contextId,
            taskId: ctx.taskId,
            role: Role.ROLE_AGENT,
            parts: [
              {
                content: { $case: 'text', value: said },
                metadata: undefined,
                filename: '',
                mediaType: 'text/plain',
              },
            ],
            metadata: {},
            extensions: [],
            referenceTaskIds: [],
          },
        },
        metadata: {},
      }),
    )
    return Promise.resolve()
  },
  cancelTask: () => Promise.resolve(),
}

const server = createA2AServer({
  agentCard: buildA2ACard(cardOptions),
  executor: echo,
  maxBodyBytes: 4096,
})

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/a2a', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const send10 = {
  jsonrpc: '2.0',
  id: 1,
  method: 'SendMessage',
  params: { message: { messageId: 'm-1', role: 'ROLE_USER', parts: [{ text: 'ping' }] } },
}

describe('the A2A server over Web requests', () => {
  it('answers a 1.0 SendMessage with the completed task', async () => {
    const res = await server.handle(post(send10, { 'a2a-version': '1.0' }))

    const body = (await res.json()) as { result: { task: { status: { state: string } } } }
    expect(body.result.task.status.state).toBe('TASK_STATE_COMPLETED')
  })

  it('answers a 0.3 message/send from a client that sends no version header', async () => {
    const res = await server.handle(
      post({
        jsonrpc: '2.0',
        id: 2,
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            messageId: 'm-2',
            role: 'user',
            parts: [{ kind: 'text', text: 'ping' }],
          },
        },
      }),
    )

    const body = (await res.json()) as { result: { kind: string; status: { state: string } } }
    expect([body.result.kind, body.result.status.state]).toEqual(['task', 'completed'])
  })

  it('streams SendStreamingMessage as server-sent events', async () => {
    const res = await server.handle(
      post({ ...send10, method: 'SendStreamingMessage' }, { 'a2a-version': '1.0' }),
    )

    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(await res.text()).toContain('TASK_STATE_COMPLETED')
  })

  it('refuses a method other than POST', async () => {
    expect((await server.handle(new Request('http://localhost/a2a'))).status).toBe(405)
  })

  it('refuses a body over the limit with 413', async () => {
    expect((await server.handle(post('x'.repeat(5000)))).status).toBe(413)
  })

  it('answers a JSON-RPC parse error to a body that is not JSON', async () => {
    const body = (await (await server.handle(post('{nope'))).json()) as { error: { code: number } }
    expect(body.error.code).toBe(-32700)
  })

  it('answers a content type error to a body that is not JSON by type', async () => {
    const res = await server.handle(
      post(send10, { 'content-type': 'text/plain', 'a2a-version': '1.0' }),
    )
    const body = (await res.json()) as { error: { code: number } }
    expect(body.error.code).toBe(-32005)
  })

  it('refuses a protocol version the card does not list', async () => {
    const res = await server.handle(post(send10, { 'a2a-version': '9.0' }))
    const body = (await res.json()) as { error: { code: number } }
    expect(body.error.code).toBe(-32009)
  })
})

describe('the A2A agent card', () => {
  it('serves the 1.0 card, endpoint listed for 1.0 and 0.3, to a request with no version', async () => {
    const res = await a2aCardResponse(cardOptions, new Request('http://localhost/card'))

    const card = AgentCard.fromJSON(await res.json())
    expect(card.supportedInterfaces.map((i) => i.protocolVersion)).toEqual(['1.0', '0.3'])
  })

  it('serves the 0.3 card to a client that asks for 0.3', async () => {
    const res = await a2aCardResponse(
      cardOptions,
      new Request('http://localhost/card', { headers: { 'a2a-version': '0.3' } }),
    )

    const card = (await res.json()) as { url: string; protocolVersion: string }
    expect([card.url, card.protocolVersion]).toEqual(['http://localhost/a2a', '0.3.0'])
  })

  it('answers 304 to a request that already holds the current card', async () => {
    const first = await a2aCardResponse(cardOptions, new Request('http://localhost/card'))
    const etag = first.headers.get('etag') ?? ''

    const again = await a2aCardResponse(
      cardOptions,
      new Request('http://localhost/card', { headers: { 'if-none-match': etag } }),
    )

    expect(again.status).toBe(304)
  })

  it('names a bearer scheme the caller must present', () => {
    const card = buildA2ACard({ ...cardOptions, security: { type: 'bearer', bearerFormat: 'JWT' } })

    expect(AgentCard.toJSON(card)).toMatchObject({
      securitySchemes: {
        bearer: { httpAuthSecurityScheme: { scheme: 'Bearer', bearerFormat: 'JWT' } },
      },
    })
  })
})
