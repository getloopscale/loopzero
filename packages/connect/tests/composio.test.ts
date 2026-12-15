import { describe, expect, it } from 'vitest'

import {
  composioToolkit,
  createConnectHandler,
  createInMemoryConnectionStore,
  defineConnections,
} from '../src/index.js'

/** Composio's REST API v3.1, with the fields its reference documents (read on 2026-12-15). */
function composioStub() {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = []
  const state = { status: 'ACTIVE', sessions: 0 }
  const answers: [RegExp, (path: string) => unknown][] = [
    [
      /^POST \/tool_router\/session$/,
      () => {
        const id = `s${String(++state.sessions)}`
        return { session_id: id, mcp: { type: 'http', url: `https://mcp.composio.example/${id}` } }
      },
    ],
    [
      /^POST \/tool_router\/session\/s\d+\/link$/,
      () => ({
        link_token: 'lt',
        redirect_url: 'https://connect.composio.example/lt',
        connected_account_id: 'ca_1',
      }),
    ],
    [/^GET \/connected_accounts\/ca_1$/, () => ({ id: 'ca_1', status: state.status })],
    [/^DELETE \/connected_accounts\/ca_1\?revoke_on_delete=true$/, () => ({ success: true })],
  ]
  const fetcher = (url: string, init: RequestInit): Promise<Response> => {
    expect(new Headers(init.headers).get('x-api-key')).toBe('project-key')
    const path = url.replace('https://backend.composio.dev/api/v3.1', '')
    const method = init.method ?? 'GET'
    const body = init.body === undefined ? {} : JSON.parse(String(init.body))
    calls.push({ method, path, body: body as Record<string, unknown> })
    const answer = answers.find(([pattern]) => pattern.test(`${method} ${path}`))
    return Promise.resolve(
      answer ? Response.json(answer[1](path)) : new Response('not found', { status: 404 }),
    )
  }
  return { calls, state, fetch: fetcher as unknown as typeof fetch }
}

function setup() {
  const stub = composioStub()
  const gmail = composioToolkit({ apiKey: 'project-key', toolkit: 'gmail', fetch: stub.fetch })
  const connections = defineConnections({
    providers: { gmail },
    store: createInMemoryConnectionStore(),
    secret: 's'.repeat(32),
  })
  const handle = createConnectHandler(connections, { userId: () => 'ana' })
  const visit = async (url: string) =>
    (await handle(new Request(url))).headers.get('location') ?? ''
  const start = async () => {
    expect(await visit('https://app.example/connect/gmail/start')).toBe(
      'https://connect.composio.example/lt',
    )
    return String(stub.calls.at(-1)?.body.callback_url)
  }
  return { stub, connections, visit, start }
}

describe('an account connected through Composio', () => {
  it("gives a session of the user's own, limited to the toolkit and the account", async () => {
    const { stub, connections, visit, start } = setup()
    const callback = await start()
    const back = await visit(`${callback}&status=success&connected_account_id=ca_1`)

    expect(back).toBe('https://app.example/?connected=gmail')
    expect(stub.calls.at(-1)?.body).toEqual({
      user_id: 'ana',
      toolkits: { enable: ['gmail'] },
      manage_connections: { enable: false },
      workbench: { enable: false },
      connected_accounts: { gmail: ['ca_1'] },
    })
    expect(await connections.connectionTools({ userId: 'ana' })).toEqual({
      gmail: {
        type: 'http',
        url: 'https://mcp.composio.example/s2',
        headers: { 'x-api-key': 'project-key' },
      },
    })
    await connections.disconnect('ana', 'gmail')
    expect(stub.calls.at(-1)?.method).toBe('DELETE')
  })

  it('does not believe what the redirect says about the account', async () => {
    const { stub, visit, start } = setup()
    const other = `${await start()}&status=success&connected_account_id=ca_2`
    expect(await visit(other)).toBe('https://app.example/?connect_error=account_mismatch')

    stub.state.status = 'FAILED'
    const failed = `${await start()}&status=success&connected_account_id=ca_1`
    expect(await visit(failed)).toBe('https://app.example/?connect_error=account_not_active')
  })
})
