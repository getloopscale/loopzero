import { describe, expect, it } from 'vitest'

import { createAdminRpc } from '../../src/admin-rpc/index.js'
import { HostError } from '../../src/host-error.js'
import {
  createLogTail,
  createUsageTally,
  LOG_TAIL_MAX_LIMIT,
  operatorConsoleMethods,
  type OperatorApproval,
} from '../../src/operator-console/index.js'

const TOKEN = 'operator-console-token-0123456789'

describe('createLogTail', () => {
  it('reads every line from the start, then only the lines after the cursor it returned', () => {
    const tail = createLogTail()
    tail.write('first')
    tail.write('second\nthird')
    const page = tail.read()
    expect(page).toEqual({ cursor: 3, lines: ['first', 'second', 'third'], truncated: false })
    tail.write('fourth')
    expect(tail.read({ cursor: page.cursor })).toEqual({
      cursor: 4,
      lines: ['fourth'],
      truncated: false,
    })
    expect(tail.read({ cursor: 4 })).toEqual({ cursor: 4, lines: [], truncated: false })
  })

  it('drops blank lines and cuts a line over maxLineChars, marking the cut', () => {
    const tail = createLogTail({ maxLineChars: 5 })
    tail.write('\n  \nabcdefgh')
    expect(tail.read().lines).toEqual(['abcde…'])
  })

  it('keeps the newest lines and says so when the cursor asked for lines it dropped', () => {
    const tail = createLogTail({ capacity: 2 })
    for (const line of ['a', 'b', 'c', 'd']) tail.write(line)
    expect(tail.read()).toEqual({ cursor: 4, lines: ['c', 'd'], truncated: true })
    expect(tail.read({ cursor: 1 })).toEqual({ cursor: 4, lines: ['c', 'd'], truncated: true })
    expect(tail.read({ cursor: 2 })).toEqual({ cursor: 4, lines: ['c', 'd'], truncated: false })
  })

  it('returns the newest lines under limit and marks the older ones it left out', () => {
    const tail = createLogTail()
    for (const line of ['a', 'b', 'c']) tail.write(line)
    expect(tail.read({ limit: 1 })).toEqual({ cursor: 3, lines: ['c'], truncated: true })
  })

  it('reads the whole tail for a cursor past its end, as after a restart', () => {
    const tail = createLogTail()
    tail.write('only')
    expect(tail.read({ cursor: 99 })).toEqual({ cursor: 1, lines: ['only'], truncated: false })
  })

  it('refuses a capacity that is not a positive integer, and a negative cursor', () => {
    expect(() => createLogTail({ capacity: 0 })).toThrow(HostError)
    expect(() => createLogTail().read({ cursor: -1 })).toThrow(
      /cursor must be a non-negative integer/,
    )
  })
})

describe('createUsageTally', () => {
  it('sums the turns by surface and by model, counting an unpriced turn apart from the cost', () => {
    const tally = createUsageTally({ now: () => 1_000 })
    tally.record({
      surface: 'webchat',
      model: 'm/a',
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.5,
    })
    tally.record({
      surface: 'channel',
      model: 'm/a',
      inputTokens: 1,
      outputTokens: 2,
      costUsd: 0.25,
    })
    tally.record({ surface: 'channel', model: 'm/b', inputTokens: 3, outputTokens: 4 })
    const summary = tally.summary()
    expect(summary.since).toBe(1_000)
    expect(summary.totals).toEqual({
      turns: 3,
      inputTokens: 14,
      outputTokens: 11,
      costUsd: 0.75,
      unpricedTurns: 1,
    })
    expect(summary.byModel).toEqual([
      { key: 'm/a', turns: 2, inputTokens: 11, outputTokens: 7, costUsd: 0.75, unpricedTurns: 0 },
      { key: 'm/b', turns: 1, inputTokens: 3, outputTokens: 4, costUsd: 0, unpricedTurns: 1 },
    ])
    expect(summary.bySurface.map((group) => [group.key, group.turns])).toEqual([
      ['webchat', 1],
      ['channel', 2],
    ])
  })

  it('refuses a negative or fractional count and a negative cost, keeping the totals unchanged', () => {
    const tally = createUsageTally()
    expect(() =>
      tally.record({ surface: 's', model: 'm', inputTokens: -1, outputTokens: 0 }),
    ).toThrow(/inputTokens/)
    expect(() =>
      tally.record({ surface: 's', model: 'm', inputTokens: 0, outputTokens: 1.5 }),
    ).toThrow(/outputTokens/)
    expect(() =>
      tally.record({ surface: 's', model: 'm', inputTokens: 0, outputTokens: 0, costUsd: -2 }),
    ).toThrow(/costUsd/)
    expect(tally.summary().totals.turns).toBe(0)
  })
})

/** The methods behind the admin RPC endpoint, called as the console page calls them. */
function endpoint(sources: Parameters<typeof operatorConsoleMethods>[0]) {
  const rpc = createAdminRpc({ token: TOKEN, methods: operatorConsoleMethods(sources) })
  return async (method: string, params?: unknown, token = TOKEN) => {
    const response = await rpc(
      new Request('http://instance.test/api/v1/admin/rpc', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(params === undefined ? { method } : { method, params }),
      }),
    )
    if (response === undefined) throw new Error('the endpoint did not answer its own path')
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
}

describe('operatorConsoleMethods', () => {
  it('offers only the methods whose source is given', async () => {
    const call = endpoint({ logs: createLogTail() })
    const listed = await call('commands.list')
    expect((listed.body.payload as { methods: string[] }).methods).toEqual([
      'commands.list',
      'logs.tail',
    ])
    expect((await call('sessions.list')).status).toBe(400)
  })

  it('tails the logs by cursor and refuses a limit over the bound', async () => {
    const logs = createLogTail()
    logs.write('loopclaw: listening')
    const call = endpoint({ logs })
    expect((await call('logs.tail')).body.payload).toEqual({
      cursor: 1,
      lines: ['loopclaw: listening'],
      truncated: false,
    })
    expect((await call('logs.tail', { cursor: 1 })).body.payload).toEqual({
      cursor: 1,
      lines: [],
      truncated: false,
    })
    const refused = await call('logs.tail', { limit: LOG_TAIL_MAX_LIMIT + 1 })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await call('logs.tail', { file: 'x' })).status).toBe(400)
  })

  it('refuses every method without the bearer token, before any source is read', async () => {
    let read = false
    const call = endpoint({
      sessions: () => {
        read = true
        return []
      },
    })
    expect((await call('sessions.list', undefined, 'wrong-token-0123456789')).status).toBe(401)
    expect(read).toBe(false)
  })

  it('answers the usage totals', async () => {
    const usage = createUsageTally({ now: () => 5 })
    usage.record({ surface: 'control', model: 'm', inputTokens: 2, outputTokens: 3, costUsd: 0.01 })
    const payload = (await endpoint({ usage })('sessions.usage')).body.payload as {
      since: number
      totals: { turns: number }
    }
    expect(payload.since).toBe(5)
    expect(payload.totals.turns).toBe(1)
  })

  it('lists the sessions up to limit with the full count', async () => {
    const sessions = [
      { id: 'b', modifiedAt: 2 },
      { id: 'a', modifiedAt: 1 },
    ]
    const call = endpoint({ sessions: async () => sessions })
    expect((await call('sessions.list')).body.payload).toEqual({ count: 2, sessions })
    expect((await call('sessions.list', { limit: 1 })).body.payload).toEqual({
      count: 2,
      sessions: [sessions[0]],
    })
    expect((await call('sessions.list', { limit: 0 })).status).toBe(400)
  })

  it('lists the standing approvals and revokes one, answering 404 for a command it does not hold', async () => {
    let held: OperatorApproval[] = [
      { command: 'git status', grantedAt: '2026-12-01T00:00:00.000Z' },
    ]
    const call = endpoint({
      approvals: {
        list: () => held,
        revoke: (command) => {
          const before = held.length
          held = held.filter((entry) => entry.command !== command)
          return held.length < before
        },
      },
    })
    expect((await call('exec.approvals.get')).body.payload).toEqual({ approvals: held })
    expect((await call('exec.approvals.revoke', { command: 'git status' })).body.payload).toEqual({
      command: 'git status',
      revoked: true,
    })
    expect(held).toEqual([])
    const missing = await call('exec.approvals.revoke', { command: 'rm -rf /' })
    expect(missing.status).toBe(404)
    expect(JSON.stringify(missing.body)).not.toContain('rm -rf')
    expect((await call('exec.approvals.revoke', {})).status).toBe(400)
  })
})
