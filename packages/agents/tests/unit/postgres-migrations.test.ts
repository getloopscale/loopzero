import { describe, expect, it } from 'vitest'

import { migrationOnce, type PostgresMigrationTrack } from '../../src/postgres/migrations.js'
import type { PostgresPool } from '../../src/postgres/postgres-pool.js'

const track: PostgresMigrationTrack = {
  family: 'test',
  migrations: [{ version: 1, name: 'first', statements: (t) => [`CREATE TABLE ${t} (id int)`] }],
}

/** A pool whose first `connect` fails, as a server that is still starting would. */
function flakyPool(): { pool: PostgresPool; statements: string[] } {
  const statements: string[] = []
  let attempts = 0
  const pool: PostgresPool = {
    query: () => Promise.resolve({ rows: [] }),
    connect: () => {
      attempts += 1
      if (attempts === 1)
        return Promise.reject(
          Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        )
      return Promise.resolve({
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors PostgresQueryable
        query: <R>(sql: string) => {
          statements.push(sql)
          return Promise.resolve({ rows: [] as R[] })
        },
        release: () => undefined,
      })
    },
  }
  return { pool, statements }
}

describe('migrationOnce', () => {
  it('retries after a failed attempt instead of remembering the failure', async () => {
    const { pool, statements } = flakyPool()
    const migrate = migrationOnce(pool, 'things', track)
    await expect(migrate()).rejects.toThrow('ECONNREFUSED')
    await migrate()
    expect(statements).toContain('CREATE TABLE "things" (id int)')
  })

  it('applies the migrations once however many callers wait for them', async () => {
    const { pool, statements } = flakyPool()
    const migrate = migrationOnce(pool, 'things', track)
    await migrate().catch(() => undefined)
    await Promise.all([migrate(), migrate(), migrate()])
    expect(statements.filter((sql) => sql.startsWith('CREATE TABLE "things"'))).toHaveLength(1)
  })

  it('rolls back and reports the failing statement when a migration step fails', async () => {
    const statements: string[] = []
    const pool: PostgresPool = {
      query: () => Promise.resolve({ rows: [] }),
      connect: () =>
        Promise.resolve({
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors PostgresQueryable
          query: <R>(sql: string) => {
            statements.push(sql)
            if (sql.startsWith('CREATE TABLE "things"'))
              return Promise.reject(new Error('permission denied for schema public'))
            return Promise.resolve({ rows: [] as R[] })
          },
          release: () => undefined,
        }),
    }
    await expect(migrationOnce(pool, 'things', track)()).rejects.toThrow('permission denied')
    expect(statements.at(-1)).toBe('ROLLBACK')
    expect(statements.some((sql) => sql.startsWith('INSERT INTO "things_migrations"'))).toBe(false)
  })
})
