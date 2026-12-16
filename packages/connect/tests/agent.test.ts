import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'

import { createLoopZeroHandler } from 'loopzero/server/handler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  createConnectHandler,
  createInMemoryConnectionStore,
  defineConnections,
  oauthProvider,
} from '../src/index.js'
import { oauthStub } from './provider-stub.js'

interface Message {
  role: string
  content: unknown
}
interface ModelRequest {
  messages: Message[]
  tools?: { function: { name: string } }[]
}
interface RpcRequest {
  id?: number
  method: string
}

async function bodyOf<Body>(req: IncomingMessage): Promise<Body | undefined> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString()
  return text === '' ? undefined : (JSON.parse(text) as Body)
}

/** Calls the one tool it is offered, and then repeats the tool's result. */
const model = createServer((req, res) => {
  void bodyOf<ModelRequest>(req).then((body) => {
    const result = [...(body?.messages ?? [])].reverse().find(({ role }) => role === 'tool')
    const name = body?.tools?.[0]?.function.name
    const call = { index: 0, id: 'c1', type: 'function', function: { name, arguments: '{}' } }
    const choice = result
      ? { delta: { role: 'assistant', content: String(result.content) }, finish_reason: 'stop' }
      : { delta: { role: 'assistant', tool_calls: [call] }, finish_reason: 'tool_calls' }
    const chunk = { id: 's', object: 'chat.completion.chunk', created: 0, model: 'm' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const line = JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] })
    res.end(`data: ${line}\n\ndata: [DONE]\n\n`)
  })
})

/** A remote MCP server whose `whoami` answers with the token of the request. */
const mcp = createServer((req, res) => {
  void bodyOf<RpcRequest>(req).then((rpc) => {
    if (rpc?.id === undefined) {
      res.writeHead(req.method === 'POST' ? 202 : 405).end()
      return
    }
    const text = `the mailbox of ${req.headers.authorization ?? 'nobody'}`
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'mail', version: '1' },
      },
      'tools/list': {
        tools: [{ name: 'whoami', description: 'whoami', inputSchema: { type: 'object' } }],
      },
      'tools/call': { content: [{ type: 'text', text }] },
    }
    const result = results[rpc.method]
    const answer = result ? { result } : { error: { code: -32601, message: 'no such method' } }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, ...answer }))
  })
})

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

describe('an agent with the accounts of its user', () => {
  let mcpUrl = ''
  beforeAll(async () => {
    mcpUrl = `${await listen(mcp)}/mcp`
    vi.stubEnv('OPENAI_API_KEY', `sk-${'x'.repeat(20)}`)
    vi.stubEnv('OPENAI_API_BASE_URL', `${await listen(model)}/v1`)
  })
  afterAll(() => {
    model.close()
    mcp.close()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("connection tools resolve with the requesting user's token and never another user's", async () => {
    const stub = oauthStub()
    const connections = defineConnections({
      store: createInMemoryConnectionStore(),
      secret: 's'.repeat(32),
      providers: {
        mail: oauthProvider({
          authorizationUrl: 'https://mail.example/authorize',
          tokenUrl: 'https://mail.example/token',
          clientId: 'client',
          clientSecret: 'client-secret',
          mcpUrl,
          fetch: stub.fetch,
        }),
      },
    })
    vi.stubGlobal('connectionsOfTheTest', connections)
    const connect = createConnectHandler(connections, {
      userId: (request) => request.headers.get('x-user'),
    })
    const visit = (url: string, user: string) =>
      connect(new Request(url, { headers: { 'x-user': user } }))
    for (const user of ['ana', 'bia']) {
      const started = await visit('https://app.example/connect/mail/start', user)
      const back = stub.consent(started.headers.get('location') ?? '', user)
      expect((await visit(back, user)).headers.get('location')).toContain('connected=mail')
    }

    const agents = createLoopZeroHandler({
      projectRoot: fileURLToPath(new URL('./fixtures/app', import.meta.url)),
      subject: (request) => ({ id: request.headers.get('x-user') ?? '' }),
    })
    const ask = async (user: string): Promise<string> => {
      const response = await agents(
        new Request('https://app.example/api/agents/inbox', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-loopzero-action': '1',
            'x-user': user,
          },
          body: JSON.stringify({ message: 'whose mailbox is it?' }),
        }),
      )
      return await response.text()
    }

    const answers = await Promise.all([ask('ana'), ask('bia'), ask('ana'), ask('bia')])
    for (const [index, answer] of answers.entries()) {
      const [mine, theirs] = index % 2 === 0 ? ['ana', 'bia'] : ['bia', 'ana']
      expect(answer).toContain(`the mailbox of Bearer access-${mine}-`)
      expect(answer).not.toContain(`access-${theirs}-`)
    }
  })
})
