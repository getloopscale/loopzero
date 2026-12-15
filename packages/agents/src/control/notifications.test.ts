import { describe, expect, it } from 'vitest'

import { createInMemoryNotificationStore, type NotificationStore } from './notification-store.js'
import { createNotificationCenter, NotificationDeliveryError } from './notifications.js'
import { createSessionStore, type SessionStore } from './session-store.js'

/** An agent that keeps what it was told, the way a real session keeps its history. */
interface Agent {
  history: string[]
}

interface Harness {
  sessions: SessionStore
  agents: Map<string, Agent>
  /** Holds the running turn open until released. */
  holdTurns: () => () => void
}

function harness(): Harness {
  const agents = new Map<string, Agent>()
  let hold: Promise<void> | undefined
  let built = 0
  const sessions = createSessionStore<Agent>({
    build: async () => {
      built += 1
      const agent: Agent = { history: [] }
      agents.set(`agent-${built}`, agent)
      return agent
    },
    runTurn: async (c) => {
      c.agent.history.push(c.message)
      if (hold !== undefined) await hold
      return { ok: true }
    },
    steerAgent: async (agent, message) => {
      agent.history.push(message)
    },
    dispose: async () => undefined,
  })
  return {
    sessions,
    agents,
    holdTurns: () => {
      let release = (): void => undefined
      hold = new Promise<void>((r) => {
        release = r
      })
      return () => {
        hold = undefined
        release()
      }
    },
  }
}

async function until(condition: () => boolean, deadlineMs = 2_000): Promise<void> {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > deadlineMs) throw new Error('the turn never started')
    await new Promise((r) => setTimeout(r, 5))
  }
}

function onlyAgent(h: Harness): Agent {
  const [agent] = [...h.agents.values()]
  if (agent === undefined) throw new Error('no agent was built')
  return agent
}

describe('createNotificationCenter', () => {
  it('notification sent to an idle session starts a turn whose history contains the notification', async () => {
    const h = harness()
    const center = createNotificationCenter({ sessions: h.sessions })

    const record = await center.send('owner-1', {
      kind: 'ci',
      body: 'build 42 failed on main',
      priority: 'high',
    })

    expect(record.status).toBe('delivered')
    expect(record.deliveredVia).toBe('turn')
    expect(onlyAgent(h).history).toEqual([
      '[notification: ci, priority high]\nbuild 42 failed on main',
    ])
  })

  it('lets the next user message see the notification in the same history', async () => {
    const h = harness()
    const center = createNotificationCenter({ sessions: h.sessions })
    await center.send('owner-1', { kind: 'ci', body: 'build 42 failed on main' })

    await h.sessions.run('owner-1', 'why did it fail?', () => undefined, {})

    expect(onlyAgent(h).history).toEqual([
      '[notification: ci, priority medium]\nbuild 42 failed on main',
      'why did it fail?',
    ])
  })

  it('steers a notification into the turn already running on the session', async () => {
    const h = harness()
    const center = createNotificationCenter({ sessions: h.sessions })
    const release = h.holdTurns()
    const running = h.sessions.run('owner-1', 'refactor the parser', () => undefined, {})
    await until(() => h.agents.size === 1 && onlyAgent(h).history.length === 1)

    const record = await center.send('owner-1', {
      kind: 'review',
      body: 'LGTM with one nit',
      priority: 'high',
    })
    release()
    await running

    expect(record.deliveredVia).toBe('steer')
    expect(onlyAgent(h).history).toEqual([
      'refactor the parser',
      '[notification: review, priority high]\nLGTM with one nit',
    ])
  })

  it('keeps one record for two parallel sends with the same idempotency key', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    const center = createNotificationCenter({ sessions: h.sessions, store })
    const input = { kind: 'ci', body: 'build 42 failed', idempotencyKey: 'build-42' }

    const [first, second] = await Promise.all([
      center.send('owner-1', input),
      center.send('owner-1', input),
    ])

    expect(second.id).toBe(first.id)
    expect(await store.list('owner-1')).toHaveLength(1)
    expect(onlyAgent(h).history).toHaveLength(1)
  })

  it('holds a notification with a future notBefore as pending until it is due', async () => {
    const h = harness()
    let now = new Date('2026-12-14T10:00:00Z')
    const center = createNotificationCenter({ sessions: h.sessions, clock: () => now })

    const record = await center.send('owner-1', {
      kind: 'reminder',
      body: 'stand-up in 5 minutes',
      notBefore: new Date('2026-12-14T10:30:00Z'),
    })
    const early = await center.deliverDue()
    now = new Date('2026-12-14T10:31:00Z')
    const due = await center.deliverDue()

    expect(record.status).toBe('pending')
    expect(early).toEqual([])
    expect(due.map((r) => [r.id, r.status])).toEqual([[record.id, 'delivered']])
  })

  it('keeps a failed delivery pending for a retry, then marks it failed at the attempt limit', async () => {
    const failing = createSessionStore<Agent>({
      build: async () => ({ history: [] }),
      runTurn: async () => ({ ok: false, code: 'turn_failed', reason: 'provider down' }),
      steerAgent: async () => undefined,
      dispose: async () => undefined,
    })
    const center = createNotificationCenter({ sessions: failing, maxAttempts: 2 })

    const first = await center.send('owner-1', { kind: 'ci', body: 'build failed' })
    const [retried] = await center.deliverDue()

    expect(first).toMatchObject({ status: 'pending', attempts: 1, lastError: 'provider down' })
    expect(retried).toMatchObject({ status: 'failed', attempts: 2 })
  })

  it('discards a pending notification so it is never delivered', async () => {
    const h = harness()
    const center = createNotificationCenter({ sessions: h.sessions })
    const record = await center.send('owner-1', {
      kind: 'reminder',
      body: 'later',
      notBefore: new Date(Date.now() + 60_000),
    })

    const discarded = await center.discard(record.id)

    expect(discarded.status).toBe('discarded')
    expect(await center.deliverDue(new Date(Date.now() + 120_000))).toEqual([])
  })

  it('refuses a notification with an empty body', async () => {
    const center = createNotificationCenter({ sessions: harness().sessions })

    await expect(center.send('owner-1', { kind: 'ci', body: '' })).rejects.toThrow(
      /body must be a non-empty string/,
    )
  })

  it('stores through any NotificationStore', async () => {
    const calls: string[] = []
    const inner = createInMemoryNotificationStore()
    const store: NotificationStore = {
      insert: async (r) => {
        calls.push('insert')
        return inner.insert(r)
      },
      settle: async (id, token, result) => {
        calls.push(`settle ${result.status}`)
        return inner.settle(id, token, result)
      },
      claim: async (id, lease) => {
        calls.push('claim')
        return inner.claim(id, lease)
      },
      renew: (id, token, until) => inner.renew(id, token, until),
      discard: (id, now) => inner.discard(id, now),
      get: (id) => inner.get(id),
      list: (s) => inner.list(s),
      listDue: (now) => inner.listDue(now),
    }
    const center = createNotificationCenter({ sessions: harness().sessions, store })

    await center.send('owner-1', { kind: 'ci', body: 'done' })

    expect(calls).toEqual(['insert', 'claim', 'settle delivered'])
  })

  it('delivers each due notification once when two workers sweep at the same time', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    let now = new Date('2026-12-14T10:00:00Z')
    const options = { sessions: h.sessions, store, clock: () => now }
    const first = createNotificationCenter(options)
    const second = createNotificationCenter(options)
    await first.send('owner-1', {
      kind: 'reminder',
      body: 'stand-up',
      notBefore: new Date('2026-12-14T10:30:00Z'),
    })
    now = new Date('2026-12-14T10:31:00Z')

    await Promise.all([first.deliverDue(), second.deliverDue()])

    expect(onlyAgent(h).history).toEqual(['[notification: reminder, priority medium]\nstand-up'])
  })

  it('throws from deliver while the notification is still pending, so a job retries it', async () => {
    const failing = createSessionStore<Agent>({
      build: async () => ({ history: [] }),
      runTurn: async () => ({ ok: false, code: 'turn_failed', reason: 'provider down' }),
      steerAgent: async () => undefined,
      dispose: async () => undefined,
    })
    const center = createNotificationCenter({ sessions: failing })
    const record = await center.send('owner-1', {
      kind: 'ci',
      body: 'build failed',
      notBefore: new Date(Date.now() + 60_000),
    })

    await expect(center.deliver(record.id)).rejects.toBeInstanceOf(NotificationDeliveryError)
  })

  it('does not deliver a notification again while its long turn is still running', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    const options = { sessions: h.sessions, store, leaseMs: 60 }
    const first = createNotificationCenter(options)
    const second = createNotificationCenter(options)
    const release = h.holdTurns()
    const sending = first.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    await until(() => h.agents.size === 1 && onlyAgent(h).history.length === 1)
    // Longer than the lease: only a renewed one still holds here.
    await new Promise((r) => setTimeout(r, 200))

    const swept = await second.deliverDue()
    release()
    await sending

    expect(swept).toEqual([])
    expect(onlyAgent(h).history).toHaveLength(1)
  })

  it('delivers a notification whose worker died once the lease ran out', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    let now = new Date('2026-12-14T10:00:00Z')
    const center = createNotificationCenter({ sessions: h.sessions, store, clock: () => now })
    const { id } = await center.send('owner-1', {
      kind: 'ci',
      body: 'build 42 failed',
      notBefore: new Date('2026-12-14T10:01:00Z'),
    })
    now = new Date('2026-12-14T10:02:00Z')
    await store.claim(id, { token: 'dead', now, until: new Date('2026-12-14T10:03:00Z') })

    const held = await center.deliverDue()
    now = new Date('2026-12-14T10:04:00Z')
    const recovered = await center.deliverDue()

    expect(held).toEqual([])
    expect(recovered).toMatchObject([{ id, status: 'delivered', attempts: 2 }])
  })

  it('marks a notification failed when the last allowed attempt died with its worker', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    let now = new Date('2026-12-14T10:00:00Z')
    const center = createNotificationCenter({
      sessions: h.sessions,
      store,
      clock: () => now,
      maxAttempts: 1,
    })
    const { id } = await center.send('owner-1', {
      kind: 'ci',
      body: 'build 42 failed',
      notBefore: new Date('2026-12-14T10:01:00Z'),
    })
    now = new Date('2026-12-14T10:02:00Z')
    await store.claim(id, { token: 'dead', now, until: new Date('2026-12-14T10:03:00Z') })
    now = new Date('2026-12-14T10:04:00Z')

    const [record] = await center.deliverDue()

    expect(record).toMatchObject({ id, status: 'failed' })
    expect(h.agents.size).toBe(0)
  })

  it('refuses to discard a notification that is being delivered', async () => {
    const h = harness()
    const store = createInMemoryNotificationStore()
    const center = createNotificationCenter({ sessions: h.sessions, store })
    const release = h.holdTurns()
    const sending = center.send('owner-1', { kind: 'ci', body: 'build 42 failed' })
    await until(() => h.agents.size === 1 && onlyAgent(h).history.length === 1)
    const [held] = await store.list('owner-1')

    const after = await center.discard(held?.id ?? '')
    release()

    expect(after.status).toBe('pending')
    expect((await sending).status).toBe('delivered')
  })

  it('refuses a session id the session store would refuse', async () => {
    const center = createNotificationCenter({ sessions: harness().sessions })

    await expect(center.send('../owner', { kind: 'ci', body: 'x' })).rejects.toThrow(/session id/)
  })
})
