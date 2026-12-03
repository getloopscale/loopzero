// A pool standing in for PostgreSQL in the tests that need no server: the `loopclaw_schedules` rows
// live in a Map that outlives each start. It speaks only the job store's statements; the migrations
// run on a checked-out connection whose ledger reads as empty. `real-postgres.test.ts` runs the same
// paths against a real server.
import type { DatabasePool } from '../../src/database-setting.js'

export interface FakeScheduleDatabase {
  readonly rows: Map<string, string>
  /** INSERT statements into the jobs table (a copy is one). */
  writes: number
  /** How many times `end` was called. */
  ends: number
  readonly pool: DatabasePool
}

export function fakeScheduleDatabase(options: { readonly onEnd?: () => void } = {}): FakeScheduleDatabase {
  const rows = new Map<string, string>()
  const state: FakeScheduleDatabase = {
    rows,
    writes: 0,
    ends: 0,
    pool: {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors PostgresQueryable
      query: <R>(sql: string, params: readonly unknown[] = []) => {
        if (sql.startsWith('SELECT id, job')) {
          const jobs = [...rows.values()].map((text) => JSON.parse(text) as { id: string })
          return Promise.resolve({ rows: jobs.map((job) => ({ id: job.id, job })) as R[] })
        }
        if (sql.startsWith('INSERT INTO "loopclaw_schedules"')) {
          state.writes++
          if (params.length === 1) {
            for (const copied of JSON.parse(params[0] as string) as { id: string }[]) rows.set(copied.id, JSON.stringify(copied))
          } else rows.set(params[0] as string, params[1] as string)
        }
        if (sql.startsWith('DELETE FROM "loopclaw_schedules"')) rows.delete(params[0] as string)
        return Promise.resolve({ rows: [] as R[] })
      },
      connect: () =>
        Promise.resolve({
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors PostgresQueryable
          query: <R>() => Promise.resolve({ rows: [] as R[] }),
          release: () => undefined,
        }),
      end: () => {
        state.ends++
        options.onEnd?.()
        return Promise.resolve()
      },
    },
  }
  return state
}
