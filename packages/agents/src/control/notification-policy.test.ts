import { describe, expect, it } from 'vitest'

import type { AgentTurnOutcome } from '../bridge/run-agent-turn.js'

import type { NotificationPolicy } from './notification-policy.js'
import { createNotificationCenter } from './notifications.js'
import { createSessionStore, type SessionTurnContext } from './session-store.js'

interface Agent {
  history: string[]
}

/** One session whose turns end only when told to, so a test can act while one is running. */
function heldSession(turn?: (context: SessionTurnContext<Agent>) => Promise<AgentTurnOutcome>) {
  const agent: Agent = { history: [] }
  let finish: (() => void) | undefined
  const sessions = createSessionStore<Agent>({
    build: () => Promise.resolve(agent),
    runTurn: async (context) => {
      agent.history.push(context.message)
      if (turn !== undefined) return turn(context)
      if (context.message === 'long task') {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
      }
      return { ok: true }
    },
    steerAgent: (a, message) => Promise.resolve(a.history.push(message)),
    dispose: () => Promise.resolve(),
  })
  return {
    agent,
    sessions,
    /** Start a turn and return what ends it. */
    async occupy(): Promise<() => Promise<void>> {
      const running = sessions.run('owner-1', 'long task', () => undefined, {})
      const deadline = Date.now() + 2_000
      while (finish === undefined) {
        if (Date.now() > deadline) throw new Error('the turn never started')
        await new Promise((r) => setTimeout(r, 5))
      }
      return async () => {
        finish?.()
        await running
      }
    },
  }
}

describe('the delivery policy of a notification center', () => {
  it('medium priority notification is summarized while the session is busy', async () => {
    const h = heldSession()
    const center = createNotificationCenter({ sessions: h.sessions })
    const end = await h.occupy()

    const record = await center.send('owner-1', {
      kind: 'ci',
      body: 'build 42 failed on main\nstep 3: 214 lines of compiler output',
    })
    await end()

    expect(record).toMatchObject({ status: 'delivered', deliveredVia: 'steer', summarized: true })
    expect(h.agent.history).toEqual([
      'long task',
      '[1 notification]\n- ci: build 42 failed on main',
    ])
  })

  it('delivers an urgent notification whole into the running turn', async () => {
    const h = heldSession()
    const center = createNotificationCenter({ sessions: h.sessions })
    const end = await h.occupy()

    await center.send('owner-1', { kind: 'ops', body: 'db down\nfailover now', priority: 'urgent' })
    await end()

    expect(h.agent.history[1]).toBe('[notification: ops, priority urgent]\ndb down\nfailover now')
  })

  it('holds a low priority notification until the session is idle', async () => {
    const h = heldSession()
    const center = createNotificationCenter({ sessions: h.sessions })
    const end = await h.occupy()

    const sent = await center.send('owner-1', { kind: 'digest', body: 'weekly', priority: 'low' })
    const [whileBusy] = await center.deliverDue()
    await end()
    const [onceIdle] = await center.deliverDue()

    expect(sent).toMatchObject({ status: 'pending', attempts: 0 })
    expect(whileBusy).toMatchObject({ status: 'pending', attempts: 0 })
    expect(onceIdle).toMatchObject({ status: 'delivered', attempts: 1 })
  })

  it('puts the summarized notifications of one session in a single message', async () => {
    const h = heldSession()
    let action: 'queue' | 'summarize' = 'queue'
    const center = createNotificationCenter({ sessions: h.sessions, policy: () => ({ action }) })
    await center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    await center.send('owner-1', { kind: 'review', body: 'two comments' })
    action = 'summarize'

    const settled = await center.deliverDue()

    expect(settled.map((r) => r.status)).toEqual(['delivered', 'delivered'])
    expect(h.agent.history).toEqual([
      '[2 notifications]\n- ci: build 42 failed\n- review: two comments',
    ])
  })

  it('defers a notification to the date the policy names', async () => {
    const h = heldSession()
    let now = new Date('2026-12-14T22:00:00Z')
    const morning = new Date('2026-12-15T08:00:00Z')
    const policy: NotificationPolicy = (input) =>
      input.now < morning ? { action: 'defer', until: morning } : { action: 'deliver' }
    const center = createNotificationCenter({ sessions: h.sessions, policy, clock: () => now })

    const sent = await center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    const overnight = await center.deliverDue()
    now = morning
    const [delivered] = await center.deliverDue()

    expect(sent).toMatchObject({ status: 'pending', attempts: 0, notBefore: morning })
    expect(overnight).toEqual([])
    expect(delivered?.status).toBe('delivered')
  })

  it.each([
    ['persist', 'stored'],
    ['discard', 'discarded'],
  ] as const)('%s leaves the notification %s without telling the agent', async (action, status) => {
    const h = heldSession()
    const center = createNotificationCenter({ sessions: h.sessions, policy: () => ({ action }) })

    const record = await center.send('owner-1', { kind: 'ci', body: 'build 42 passed' })

    expect(record.status).toBe(status)
    expect(await center.deliverDue()).toEqual([])
    expect(h.agent.history).toEqual([])
  })

  it('returns a notification to pending when the turn failed before the model read it', async () => {
    const h = heldSession((context) => {
      context.emit({ type: 'run_started', runId: context.runId } as never)
      return Promise.resolve({ ok: false, code: 'turn_failed', reason: 'provider down' })
    })
    const center = createNotificationCenter({ sessions: h.sessions })

    const record = await center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })

    expect(record).toMatchObject({ status: 'pending', attempts: 1, lastError: 'provider down' })
  })

  it('does not run a turn again when it failed after the model had acted', async () => {
    const h = heldSession((context) => {
      context.emit({ type: 'text_delta', content: 'Reverting' } as never)
      return Promise.resolve({ ok: false, code: 'turn_failed', reason: 'provider down' })
    })
    const center = createNotificationCenter({ sessions: h.sessions })

    const record = await center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    await center.deliverDue()

    expect(record).toMatchObject({ status: 'delivered', lastError: 'provider down' })
    expect(h.agent.history).toHaveLength(1)
  })

  it('does not start again a turn the owner interrupted', async () => {
    const h = heldSession((context) => {
      h.sessions.interrupt('owner-1')
      return Promise.resolve({ ok: false, code: 'turn_cancelled', reason: context.runId })
    })
    const center = createNotificationCenter({ sessions: h.sessions })

    const record = await center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    await center.deliverDue()

    expect(record.status).toBe('delivered')
    expect(h.agent.history).toHaveLength(1)
  })
})
