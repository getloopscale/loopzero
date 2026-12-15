import {
  Client,
  type JSONRPCMessage,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client'
import type { CustomTool, Plugin } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { defineAgent } from '../../../agents/src/bridge/define-agent.js'
import { defineAppResource } from '../../src/server/agent/index.js'
import {
  handleMcpJsonRpc,
  handleMcpToolsHttp,
  type McpHttpOptions,
} from '../../src/server/agent/mcp-handler.js'
import { handleMcpStdioLine } from '../../src/server/agent/mcp-stdio.js'

const MODERN = '2026-07-28'

const tools = [
  {
    name: 'echo',
    description: 'Echo text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    handler: (input: unknown) => (input as { text: string }).text,
  },
] as unknown as CustomTool[]

const agent = {
  default: defineAgent({
    model: 'claude-sonnet-4-6',
    tools: [
      {
        name: 'wipe',
        description: 'Deletes everything',
        inputSchema: { type: 'object', properties: {} },
        handler: () => 'wiped',
      },
    ],
    approvals: { wipe: { question: 'Approve?' } },
  }),
}
const page = defineAppResource({ uri: 'ui://page', name: 'Page', html: '<p>hi</p>' })

const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

/** The official client, pinned to one era: it never falls back to the other. */
async function connect(transport: Transport, era: 'modern' | 'legacy' = 'modern'): Promise<Client> {
  const mode = era === 'modern' ? { pin: MODERN } : 'legacy'
  const client = new Client({ name: 'probe', version: '1' }, { versionNegotiation: { mode } })
  clients.push(client)
  await client.connect(transport)
  return client
}

function http(serve: (request: Request) => Promise<Response>): {
  transport: Transport
  methods: string[]
} {
  const methods: string[] = []
  const transport = new StreamableHTTPClientTransport(new URL('http://app.test/mcp'), {
    fetch: async (url, init) => {
      const request = new Request(url, init)
      if (request.method === 'POST') {
        methods.push(((await request.clone().json()) as { method: string }).method)
      }
      return serve(request)
    },
  })
  return { transport, methods }
}

const serveTools = (options?: McpHttpOptions) =>
  http((request) => handleMcpToolsHttp(tools, 'host', request, options))

const serveAgent = () =>
  http(async (request) =>
    request.method === 'POST'
      ? handleMcpJsonRpc(agent, 'ops', await request.json(), [page])
      : new Response(null, { status: 405 }),
  )

describe('a client that only speaks revision 2026-07-28', () => {
  it('lists and calls tools without ever sending initialize', async () => {
    const { transport, methods } = serveTools({ serverInfo: { version: '4.2.0' } })
    const client = await connect(transport)

    expect(client.getNegotiatedProtocolVersion()).toBe(MODERN)
    expect(client.getServerVersion()).toMatchObject({ name: 'host', version: '4.2.0' })
    expect((await client.listTools()).tools).toEqual([
      { name: 'echo', description: 'Echo text', inputSchema: tools[0]?.inputSchema },
    ])
    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } })
    expect(result.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(methods).toEqual(['server/discover', 'tools/list', 'tools/call'])
  })

  it('reads the app resources of an agent', async () => {
    const client = await connect(serveAgent().transport)
    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual(['ui://page'])
    expect((await client.readResource({ uri: 'ui://page' })).contents).toMatchObject([
      { uri: 'ui://page', text: '<p>hi</p>' },
    ])
    await expect(client.readResource({ uri: 'ui://gone' })).rejects.toThrow(/ui:\/\/gone/)
  })

  it('cannot call a tool that needs human approval', async () => {
    const client = await connect(serveAgent().transport)
    const result = await client.callTool({ name: 'wipe', arguments: {} })
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('requires human approval') },
    ])
  })

  it('is stopped by a pre_tool_call plugin', async () => {
    const plugin = {
      name: 'guard',
      version: '1',
      kind: 'general',
      register: (ctx: { on: (event: string, handler: () => unknown) => void }) => {
        ctx.on('pre_tool_call', () => ({ block: true, message: 'not today' }))
      },
    } as unknown as Plugin
    const client = await connect(serveTools({ plugins: [plugin] }).transport)
    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } })
    expect(result).toMatchObject({ isError: true, content: [{ text: 'not today' }] })
  })

  it('lists and calls tools over stdio', async () => {
    const transport: Transport = {
      start: () => Promise.resolve(),
      close: () => Promise.resolve(),
      send: async (message) => {
        const line = await handleMcpStdioLine(JSON.stringify(message), agent, 'ops')
        if (line !== null) transport.onmessage?.(JSON.parse(line) as JSONRPCMessage)
      },
    }
    const client = await connect(transport)
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['wipe'])
  })

  it('is told at once that the server sends no notifications', async () => {
    const client = await connect(serveTools().transport)
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(/not found/i)
  })

  it('is refused when the server was told to serve older revisions only', async () => {
    const { transport } = serveTools({ protocolVersions: ['2025-06-18'] })
    await expect(connect(transport)).rejects.toThrow(/2026-07-28/)
  })
})

describe('a client that only speaks the 2025 revisions', () => {
  it('lists and calls the same tools after its handshake', async () => {
    const { transport, methods } = serveTools()
    const client = await connect(transport, 'legacy')
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['echo'])
    expect((await client.callTool({ name: 'echo', arguments: { text: 'a' } })).content).toEqual([
      { type: 'text', text: 'a' },
    ])
    expect(methods[0]).toBe('initialize')
  })
})
