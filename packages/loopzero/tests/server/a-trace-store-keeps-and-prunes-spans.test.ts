/**
 * getloopscale/loopzero#184: what every trace store does, in memory, on SQLite and, when POSTGRES_URL
 * names a database, on PostgreSQL: it gives a trace
 * back as its spans, lists the traces of an agent with filters, and drops what its retention says
 * is too old or too many.
 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { createPostgresTraceStore } from '../../src/server/agent/trace-store-postgres.js'
import { createSqliteTraceStore } from '../../src/server/agent/trace-store-sqlite.js'
import {
  createInMemoryTraceStore,
  type StoredSpan,
  type TraceRetention,
  type TraceStore,
} from '../../src/server/agent/trace-store.js'
import type { PoolLike } from '../../src/server/storage/storage-types.js'

const POSTGRES_URL = process.env.POSTGRES_URL
const pgModule = (await import(/* @vite-ignore */ 'pg' as string).catch(() => undefined)) as
  | { default?: { Pool: new (o: object) => PoolLike & { end(): Promise<void> } } }
  | undefined
const Pool = pgModule?.default?.Pool
if (POSTGRES_URL !== undefined && Pool === undefined) {
  throw new Error('POSTGRES_URL is set but `pg` does not resolve')
}
const pool =
  POSTGRES_URL === undefined || Pool === undefined
    ? undefined
    : new Pool({ connectionString: POSTGRES_URL, max: 4 })

const dirs: string[] = []
afterAll(async () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  await pool?.end()
})

const stores: [string, (retention?: TraceRetention) => TraceStore][] = [
  [
    'in memory',
    (retention) => createInMemoryTraceStore(retention === undefined ? {} : { retention }),
  ],
  [
    'on SQLite',
    (retention) => {
      const dir = mkdtempSync(join(tmpdir(), 'trace-store-'))
      dirs.push(dir)
      return createSqliteTraceStore({
        path: join(dir, 'traces.db'),
        ...(retention === undefined ? {} : { retention }),
      })
    },
  ],
  ...(pool === undefined
    ? []
    : [
        [
          'on PostgreSQL',
          (retention?: TraceRetention) =>
            createPostgresTraceStore({
              pool,
              // Each case gets its own tables, so the cases cannot see each other's spans.
              tablePrefix: `t${randomUUID().replaceAll('-', '').slice(0, 20)}`,
              ...(retention === undefined ? {} : { retention }),
            }),
        ] as [string, (retention?: TraceRetention) => TraceStore],
      ]),
]

const HOUR = 3_600_000

function runSpans(traceId: string, endedAt: number, extra: Partial<StoredSpan> = {}): StoredSpan[] {
  const run: StoredSpan = {
    traceId,
    spanId: RUN(traceId),
    name: 'agent.run',
    startedAt: endedAt - 1000,
    endedAt,
    status: 'ok',
    attributes: { agent: 'support', sessionId: 's-1' },
    ...extra,
  }
  const tool: StoredSpan = {
    traceId,
    spanId: `${traceId.slice(0, 12)}0002`,
    parentSpanId: run.spanId,
    name: 'agent.tool',
    startedAt: endedAt - 500,
    endedAt: endedAt - 100,
    status: 'ok',
    attributes: { agent: 'support', tool: 'lookup' },
  }
  return [run, tool]
}

const id = (n: number): string => n.toString(16).padStart(32, '0')
/** The span id of the run span `runSpans` makes for `traceId`. */
const RUN = (traceId: string): string => `${traceId.slice(0, 12)}0001`

describe.each(stores)('a trace store %s', (_name, create) => {
  it('gives a trace back as the spans it was given', async () => {
    const store = create()
    const spans = runSpans(id(1), Date.now())
    for (const span of spans) await store.recordSpan(span)

    const trace = await store.get(id(1))

    expect(trace?.spans.map((s) => s.name).sort()).toEqual(['agent.run', 'agent.tool'])
  })

  it('lists the traces of one agent, newest first, filtered by session and status', async () => {
    const store = create()
    const now = Date.now()
    for (const span of runSpans(id(1), now - 3000)) await store.recordSpan(span)
    for (const span of runSpans(id(2), now - 2000, { status: 'error' }))
      await store.recordSpan(span)
    for (const span of runSpans(id(3), now - 1000, {
      attributes: { agent: 'support', sessionId: 's-2' },
    }))
      await store.recordSpan(span)
    for (const span of runSpans(id(4), now, { attributes: { agent: 'billing' } }))
      await store.recordSpan(span)

    const all = await store.list({ agentName: 'support', limit: 10 })
    const failed = await store.list({ agentName: 'support', status: 'error', limit: 10 })
    const session = await store.list({ agentName: 'support', sessionId: 's-2', limit: 10 })
    const window = await store.list({
      agentName: 'support',
      from: now - 2500,
      to: now - 1500,
      limit: 10,
    })

    expect([all, failed, session, window].map((l) => l.map((t) => t.traceId))).toEqual([
      [id(3), id(2), id(1)],
      [id(2)],
      [id(3)],
      [id(2)],
    ])
  })

  it('drops the spans older than its maximum age', async () => {
    const store = create({ maxAgeMs: 24 * HOUR })
    const now = Date.now()
    for (const span of runSpans(id(1), now - 48 * HOUR)) await store.recordSpan(span)
    for (const span of runSpans(id(2), now - HOUR)) await store.recordSpan(span)
    const before = await store.countSpans()

    const removed = await store.prune(now)

    expect([before, removed, await store.countSpans(), await store.get(id(1))]).toEqual([
      4,
      2,
      2,
      undefined,
    ])
  })

  it('drops the oldest spans past its maximum count', async () => {
    const store = create({ maxSpans: 3 })
    const now = Date.now()
    for (const span of runSpans(id(1), now - 3000)) await store.recordSpan(span)
    for (const span of runSpans(id(2), now - 1000)) await store.recordSpan(span)
    const before = await store.countSpans()

    const removed = await store.prune(now)

    expect([before, removed, await store.countSpans()]).toEqual([4, 1, 3])
    expect((await store.get(id(2)))?.spans).toHaveLength(2)
  })

  it('keeps the run a scorer reads beside its trace, and drops it with the trace', async () => {
    const store = create({ maxAgeMs: HOUR })
    const now = Date.now()
    for (const span of runSpans(id(1), now - 2 * HOUR)) await store.recordSpan(span)
    const run = {
      runSpanId: RUN(id(1)),
      agentName: 'support',
      input: 'hi',
      answer: 'hello',
      toolCalls: [],
    }
    await store.recordRun(id(1), run)
    const kept = (await store.get(id(1)))?.runs

    await store.prune(now)

    expect([kept, await store.get(id(1))]).toEqual([[run], undefined])
  })

  it('keeps one record per run of a trace, and replaces only the record of the same run', async () => {
    const store = create()
    for (const span of runSpans(id(1), Date.now())) await store.recordSpan(span)
    const record = (runSpanId: string, input: string) => ({
      runSpanId,
      agentName: 'support',
      input,
      answer: 'hello',
      toolCalls: [],
    })
    await store.recordRun(id(1), record(RUN(id(1)), 'first'))
    await store.recordRun(id(1), record('9'.repeat(16), 'another run'))
    await store.recordRun(id(1), record(RUN(id(1)), 'first, again'))

    const runs = (await store.get(id(1)))?.runs ?? []

    expect(runs.map((r) => `${r.runSpanId} ${r.input}`).sort((a, b) => a.localeCompare(b))).toEqual(
      [`${RUN(id(1))} first, again`, `${'9'.repeat(16)} another run`],
    )
  })

  it("counts only a run's own spans, not another agent's run hung under it", async () => {
    const store = create()
    for (const span of runSpans(id(1), Date.now())) await store.recordSpan(span)
    // A run of another agent whose traceparent named the support run's span as its parent.
    await store.recordSpan({
      ...runSpans(id(1), Date.now())[0],
      spanId: '7'.repeat(16),
      parentSpanId: RUN(id(1)),
      attributes: { agent: 'billing' },
    })

    const [summary] = await store.list({ agentName: 'support', limit: 10 })

    expect(summary?.spanCount).toBe(2)
  })

  it("counts only a run's own spans, not a run of the same agent hung under it", async () => {
    const store = create()
    for (const span of runSpans(id(1), Date.now())) await store.recordSpan(span)
    // A second run of the same agent, whose traceparent named the first run's span.
    await store.recordSpan({
      ...runSpans(id(1), Date.now())[0],
      spanId: '9'.repeat(16),
      parentSpanId: RUN(id(1)),
    })

    const summaries = await store.list({ agentName: 'support', limit: 10 })
    const counts = summaries.map((s) => s.spanCount).sort((a, b) => a - b)

    expect(counts).toEqual([1, 2])
  })

  it('drops the record of a run whose spans went, while another run of the trace stays', async () => {
    const store = create({ maxAgeMs: HOUR })
    const now = Date.now()
    for (const span of runSpans(id(1), now - 2 * HOUR)) await store.recordSpan(span)
    const later = {
      ...runSpans(id(1), now)[0],
      spanId: '8'.repeat(16),
      attributes: { agent: 'billing' },
    }
    await store.recordSpan(later)
    const record = (runSpanId: string, agentName: string) => ({
      runSpanId,
      agentName,
      input: `${agentName} question`,
      answer: 'hello',
      toolCalls: [],
    })
    await store.recordRun(id(1), record(RUN(id(1)), 'support'))
    await store.recordRun(id(1), record(later.spanId, 'billing'))

    await store.prune(now)

    expect((await store.get(id(1)))?.runs.map((r) => r.agentName)).toEqual(['billing'])
  })
})

describe('a trace store on SQLite whose database is locked', () => {
  it('rejects the write instead of throwing, so a caller that only catches keeps running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trace-store-'))
    dirs.push(dir)
    const path = join(dir, 'traces.db')
    const store = createSqliteTraceStore({ path })
    const { DatabaseSync } = (await import('node:sqlite' as string)) as {
      DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void }
    }
    const holder = new DatabaseSync(path)
    holder.exec('BEGIN EXCLUSIVE')

    let outcome: string
    try {
      outcome = await store.recordSpan(runSpans(id(7), Date.now())[0]).then(
        () => 'stored',
        (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
      )
    } catch (error) {
      outcome = `threw: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      holder.exec('ROLLBACK')
      holder.close()
    }

    expect(outcome).toMatch(/^rejected: .*locked/)
  })
})
