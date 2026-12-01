import { describe, expect, it, vi } from 'vitest'

const agentFor = vi.fn((_input: unknown) => 'work')
const createAccountRouter = vi.fn((_options: unknown) => ({ agentFor, match: vi.fn() }))

vi.mock('loopzero-host/channel-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('loopzero-host/channel-accounts')>()),
  createAccountRouter,
}))

const { createAgentRouter } = await import('../src/routing/routing-env.js')

describe('the agent router delegates to the framework account router', () => {
  it('builds the account router from its config and answers with the agent it chooses', () => {
    const router = createAgentRouter({
      defaultAgent: 'main',
      agents: [
        { id: 'main', workspace: '/m' },
        { id: 'work', workspace: '/w' },
      ],
      routes: [{ agent: 'work', platform: 'slack', account: 'bot2' }],
      channelRoutes: [{ agent: 'work', platform: 'slack', peer: 'C1' }],
    })
    expect(createAccountRouter).toHaveBeenCalledWith({
      defaultAgent: 'main',
      agents: ['main', 'work'],
      routes: [
        { agent: 'work', platform: 'slack', channel: 'C1' },
        { agent: 'work', platform: 'slack', account: 'bot2' },
      ],
    })
    // The platform here has no rule of its own: only the account router can have answered "work".
    expect(router.route({ platform: 'telegram', account: 'alerts', peer: 'u1' }).id).toBe('work')
    expect(agentFor).toHaveBeenCalledWith({ platform: 'telegram', account: 'alerts', peer: 'u1' })
  })
})
