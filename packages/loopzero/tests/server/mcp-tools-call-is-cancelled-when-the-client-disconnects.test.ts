import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { handleMcpToolsHttp, type McpHttpOptions } from '../../src/server/agent/mcp-handler.js'

/**
 * A client that drops its HTTP request while a tool runs must stop the tool: the server aborts
 * `request.signal`, and the tool's handler receives that abort through its own `signal`.
 */
const MODERN = '2026-07-28'
const GIVE_UP_MS = 1000

/** A tool that waits for its signal, and records whether the abort reached it before it gave up. */
function waitingTool() {
  let markStarted: () => void = () => undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const seen: { aborted?: boolean } = {}
  const tool = {
    name: 'wait',
    description: 'Waits for its signal',
    inputSchema: { type: 'object', properties: {} },
    handler: async (_input: unknown, ctx?: { signal?: AbortSignal }) => {
      markStarted()
      seen.aborted = await new Promise<boolean>((resolve) => {
        const signal = ctx?.signal
        if (signal?.aborted) return resolve(true)
        const timer = setTimeout(resolve, GIVE_UP_MS, false)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve(true)
          },
          { once: true },
        )
      })
      return 'done'
    },
  }
  return { tools: [tool] as unknown as CustomTool[], started, seen }
}

const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

/**
 * Connect the official client, pinned to one era, to `handleMcpToolsHttp`. The HTTP request that
 * carries `tools/call` is aborted as soon as the tool starts, as a client that disconnects would.
 */
async function connect(
  era: 'modern' | 'legacy',
  served: ReturnType<typeof waitingTool>,
  options?: McpHttpOptions,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL('http://app.test/mcp'), {
    fetch: async (url, init) => {
      let request = new Request(url, init)
      if (request.method === 'POST') {
        const { method } = (await request.clone().json()) as { method: string }
        if (method === 'tools/call') {
          const disconnect = new AbortController()
          void served.started.then(() => disconnect.abort())
          request = new Request(request, { signal: disconnect.signal })
        }
      }
      return handleMcpToolsHttp(served.tools, 'host', request, options)
    },
  })
  const mode = era === 'modern' ? { pin: MODERN } : 'legacy'
  const client = new Client({ name: 'probe', version: '1' }, { versionNegotiation: { mode } })
  clients.push(client)
  await client.connect(transport)
  return client
}

async function callAndDisconnect(client: Client): Promise<void> {
  await client.callTool({ name: 'wait', arguments: {} }).catch(() => undefined)
}

describe('mcp tools/call when the HTTP client disconnects', () => {
  it('aborts the tool for a client of the 2025 revisions', async () => {
    const served = waitingTool()
    const client = await connect('legacy', served)
    await callAndDisconnect(client)
    expect(served.seen.aborted).toBe(true)
  })

  it('aborts the tool for a client of revision 2026-07-28', async () => {
    const served = waitingTool()
    const client = await connect('modern', served)
    await callAndDisconnect(client)
    expect(served.seen.aborted).toBe(true)
  })

  it('aborts a tool the Tasks extension runs inline for a client of revision 2026-07-28', async () => {
    const served = waitingTool()
    const client = await connect('modern', served, { tasks: { mode: 'off' } })
    await callAndDisconnect(client)
    expect(served.seen.aborted).toBe(true)
  })
})
