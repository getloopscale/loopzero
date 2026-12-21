import { describe, expect, it } from 'vitest'

import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import { AuthRequiredError } from '../../packages/loopzero/src/server/auth/auth.js'
import { mountAgent } from '../../packages/loopzero/src/server/agent/mount-agent.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../packages/loopzero/src/server/agent/serve-aux-routes.js'

/**
 * `server/context.ts` turns a credential into `ctx.subject`. When the request carries one that
 * fails (an expired or forged bearer token), the context throws `AuthRequiredError`, and the file
 * routes and actions answer 401. The agent routes must answer the same: a 500 says the server is
 * broken, and a client that would refresh its token on 401 retries forever instead.
 *
 * A context that fails for any other reason is still an outage, not a refusal, so it keeps its 500.
 */
const GATED = {
  policy: ({ subject }: { subject: unknown }) => subject !== null,
  default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }),
}

const CHAT = { name: 'chat', filePath: '/app/agents/chat.ts', agentPath: '/api/agents/chat' }

function rejecting(error: Error): () => Promise<never> {
  return () => Promise.reject(error)
}

async function runRoute(resolveSubject: () => Promise<never>): Promise<Response> {
  const request = new Request('https://app.test/api/agents/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1' },
    body: JSON.stringify({ message: 'hi' }),
  })
  return mountAgent(
    GATED as never,
    request,
    (() => 'sk-test') as never,
    {
      agentName: 'chat',
      resolveSubject,
    } as never,
  )
}

async function approvalsRoute(resolveSubject: () => Promise<never>): Promise<Response> {
  const deps = {
    agents: [CHAT] as never,
    loadModule: () => Promise.resolve(GATED),
    baseUrl: 'https://app.test',
    csrfMode: 'off' as const,
    resolveSubject,
  }
  const route = await matchAgentAuxRoute('GET', '/api/agents/chat/approvals', deps)
  if (route === null) throw new Error('the approvals route did not match')
  return serveMatchedAuxRoute(
    route,
    new Request('https://app.test/api/agents/chat/approvals'),
    deps,
  )
}

describe('a credential the app rejects, on an agent route', () => {
  it('answers 401 on the run route', async () => {
    const response = await runRoute(rejecting(new AuthRequiredError('the bearer token expired')))

    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_REQUIRED',
    )
  })

  it('answers 401 on the approvals listing', async () => {
    const response = await approvalsRoute(
      rejecting(new AuthRequiredError('the bearer token expired')),
    )

    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_REQUIRED',
    )
  })

  it('still answers 500 on the approvals listing when the context fails for another reason', async () => {
    const response = await approvalsRoute(rejecting(new Error('identity backend unreachable')))

    expect(response.status).toBe(500)
  })
})
