import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { getApprovalRegistry } from '../../src/server/agent/approval-registry.js'
import { createLoopZeroHandler } from '../../src/server/agent/loopzero-handler.js'
import { PROJECT_ROOT } from '../helpers/agents-in-a-host.js'

const ORIGIN = 'https://app.example'
const handler = createLoopZeroHandler({
  projectRoot: PROJECT_ROOT,
  prefix: '/ai',
  subject: (request) => {
    const id = request.headers.get('x-user')
    return id === null ? null : { id }
  },
})

const post = (
  path: string,
  body: object,
  headers: Record<string, string> = {},
): Promise<Response> =>
  handler(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-loopzero-action': '1', ...headers },
      body: JSON.stringify(body),
    }),
  )

function emptyProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'loopzero-handler-'))
  mkdirSync(join(root, 'agents'))
  return root
}

describe('createLoopZeroHandler', () => {
  it('refuses a prefix it could not route', () => {
    for (const prefix of ['', '/', 'ai', '/ai/', '/a//b', '/a?b']) {
      expect(() => createLoopZeroHandler({ projectRoot: PROJECT_ROOT, prefix })).toThrow(TypeError)
    }
  })

  it('refuses a project with no agents, and an agent with no policy', () => {
    const projectRoot = emptyProject()
    expect(() => createLoopZeroHandler({ projectRoot })).toThrow('no agents in')

    writeFileSync(join(projectRoot, 'agents/open.ts'), 'export default {}')
    expect(() => createLoopZeroHandler({ projectRoot })).toThrow(/policy/)
  })

  it('claims its prefix and the well-known paths of its own agents, and nothing else', () => {
    const owned = [
      '/ai/greeter',
      '/ai/anything/at/all',
      '/.well-known/greeter/agent-card.json',
      '/.well-known/oauth-protected-resource/ai/desk/mcp',
    ]
    const passed = [
      '/ai',
      '/aid/greeter',
      '/api/agents/greeter',
      '/.well-known/somebody/agent-card.json',
      '/.well-known/oauth-protected-resource/api/agents/desk/mcp',
    ]
    expect(owned.filter((path) => !handler.owns(path))).toEqual([])
    expect(passed.filter((path) => handler.owns(path))).toEqual([])
  })

  it('refuses a method the run and the approve endpoint do not take', async () => {
    for (const path of ['/ai/greeter', '/ai/greeter/approve/a1']) {
      expect((await handler(new Request(`${ORIGIN}${path}`))).status).toBe(405)
    }
  })

  it('points an MCP client at the prefix, from the challenge to the metadata and the card', async () => {
    const challenge = await post('/ai/desk/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(challenge.status).toBe(401)
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(
      challenge.headers.get('www-authenticate') ?? '',
    )?.[1]
    expect(metadataUrl).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/ai/desk/mcp`)

    const metadata = await handler(new Request(metadataUrl ?? ''))
    expect(await metadata.json()).toMatchObject({ resource: `${ORIGIN}/ai/desk/mcp` })

    const card = await handler(new Request(`${ORIGIN}/ai/desk/mcp/server-card`))
    expect(await card.json()).toMatchObject({ remotes: [{ url: `${ORIGIN}/ai/desk/mcp` }] })
  })
})

describe('approvals through the handler', () => {
  const register = (approvalId: string): Promise<{ approved: boolean }> =>
    getApprovalRegistry().register(approvalId, {
      timeoutMs: 50_000,
      onTimeout: 'abort',
      owner: 'bia',
      agentName: 'payments',
    })
  const pending = (): string[] =>
    getApprovalRegistry()
      .list()
      .map((p) => p.approvalId)

  afterEach(() => {
    for (const id of pending()) getApprovalRegistry().resolve(id, false)
  })

  it('keeps a caller the policy refuses from approving through another agent', async () => {
    void register('pay-1')
    const answers = await Promise.all(
      ['payments', 'greeter', 'nobody'].map((agent) =>
        post(`/ai/${agent}/approve/pay-1`, { approved: true }, { 'x-user': 'bia' }),
      ),
    )
    expect(answers.map((answer) => answer.status)).toEqual([403, 404, 404])
    expect(pending()).toEqual(['pay-1'])
  })

  it('settles the approval for the caller who owns it and passes the policy', async () => {
    const decided = getApprovalRegistry().register('pay-2', {
      timeoutMs: 50_000,
      onTimeout: 'abort',
      owner: 'ana',
      agentName: 'payments',
    })
    const answer = await post('/ai/payments/approve/pay-2', { approved: true }, { 'x-user': 'ana' })
    expect(answer.status).toBe(200)
    expect(await decided).toMatchObject({ approved: true })
  })
})
