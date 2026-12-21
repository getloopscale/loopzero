import { describe, expect, it } from 'vitest'

import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import { createInProcessApprovalRegistry } from '../../packages/loopzero/src/server/agent/approval-registry.js'
import { handleAgentApproval } from '../../packages/loopzero/src/server/agent/approve-agent.js'
import { AuthRequiredError } from '../../packages/loopzero/src/server/auth/auth.js'
import { mountAgent } from '../../packages/loopzero/src/server/agent/mount-agent.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../packages/loopzero/src/server/agent/serve-aux-routes.js'

/**
 * Every agent route answers a caller the app could not resolve, on every path: 401 when
 * `server/context.ts` rejected the credential, 500 `IDENTITY_UNAVAILABLE` when it failed. A
 * rejected promise instead leaves the answer to the host, and a `node:http` host that does not
 * catch it stops (getloopscale/loopzero#179, #181).
 *
 * An agent whose policy admits everybody still reads the caller for its own work (whose feedback,
 * whose MCP tasks), so those paths are covered for a public agent too.
 */
const GATED = {
  policy: ({ subject }: { subject: unknown }) => subject !== null,
  default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }),
}
const PUBLIC_WITH_EXTRAS = {
  policy: 'public' as const,
  feedback: {},
  mcp: true,
  mcpTasks: {},
  default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }),
}

const node = (name: string) => ({
  name,
  filePath: `/app/agents/${name}.ts`,
  agentPath: `/api/agents/${name}`,
})

const expired = () => Promise.reject(new AuthRequiredError('the bearer token expired'))
const outage = () => Promise.reject(new Error('identity backend unreachable'))

async function codeOf(response: Response): Promise<[number, string]> {
  const body = (await response.json()) as { error: { code: string } }
  return [response.status, body.error.code]
}

async function aux(
  mod: unknown,
  name: string,
  method: string,
  path: string,
  resolveSubject: () => Promise<never>,
  body?: unknown,
): Promise<Response> {
  const deps = {
    agents: [node(name)] as never,
    loadModule: () => Promise.resolve(mod),
    baseUrl: 'https://app.test',
    csrfMode: 'off' as const,
    resolveSubject,
  }
  const route = await matchAgentAuxRoute(method, path, deps)
  if (route === null) throw new Error(`${method} ${path} did not match`)
  return serveMatchedAuxRoute(
    route,
    new Request(`https://app.test${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    deps,
  )
}

function approve(resolveSubject: () => Promise<never>): Promise<Response> {
  return handleAgentApproval(
    new Request('https://app.test/api/agents/gated/approve/ap-1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approved: true }),
    }),
    '/api/agents/gated/approve/ap-1',
    createInProcessApprovalRegistry(),
    'off',
    { policy: GATED.policy, resolveSubject },
  )
}

const mcpCall = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'agent', arguments: { message: 'hi' } },
}

describe('an agent route, when the app cannot resolve the caller', () => {
  it('answers 401 on the approve route when the credential is rejected', async () => {
    expect(await codeOf(await approve(expired))).toEqual([401, 'AUTH_REQUIRED'])
  })

  it('answers 500 IDENTITY_UNAVAILABLE on the approve route when resolution fails', async () => {
    expect(await codeOf(await approve(outage))).toEqual([500, 'IDENTITY_UNAVAILABLE'])
  })

  it('answers 401 on the feedback route of a public agent', async () => {
    const res = await aux(PUBLIC_WITH_EXTRAS, 'open', 'GET', '/api/agents/open/feedback', expired)

    expect(await codeOf(res)).toEqual([401, 'AUTH_REQUIRED'])
  })

  it('answers 500 IDENTITY_UNAVAILABLE on the feedback route of a public agent', async () => {
    const res = await aux(PUBLIC_WITH_EXTRAS, 'open', 'GET', '/api/agents/open/feedback', outage)

    expect(await codeOf(res)).toEqual([500, 'IDENTITY_UNAVAILABLE'])
  })

  it('answers 401 on the MCP route of a public agent with tasks', async () => {
    const res = await aux(
      PUBLIC_WITH_EXTRAS,
      'open',
      'POST',
      '/api/agents/open/mcp',
      expired,
      mcpCall,
    )

    expect(await codeOf(res)).toEqual([401, 'AUTH_REQUIRED'])
  })

  it('answers 500 IDENTITY_UNAVAILABLE on the MCP route of a gated agent', async () => {
    const res = await aux(
      { ...GATED, mcp: true },
      'gated',
      'POST',
      '/api/agents/gated/mcp',
      outage,
      mcpCall,
    )

    expect(await codeOf(res)).toEqual([500, 'IDENTITY_UNAVAILABLE'])
  })

  it('answers 500 IDENTITY_UNAVAILABLE on the run route', async () => {
    const res = await mountAgent(
      GATED as never,
      new Request('https://app.test/api/agents/gated', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'hi' }),
      }),
      (() => 'sk-test') as never,
      { agentName: 'gated', csrfMode: 'off', resolveSubject: outage } as never,
    )

    expect(await codeOf(res)).toEqual([500, 'IDENTITY_UNAVAILABLE'])
  })
})
