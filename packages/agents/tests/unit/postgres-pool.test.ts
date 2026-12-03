import { describe, expect, it } from 'vitest'

import {
  openPostgresPool,
  PostgresConnectionStringError,
  PostgresDriverMissingError,
} from '../../src/postgres-entry.js'

describe('openPostgresPool', () => {
  it('refuses a connection string that is not a postgres URL, before loading the driver', async () => {
    let loaded = false
    const loadDriver = (): Promise<unknown> => {
      loaded = true
      return Promise.resolve({})
    }
    expect(() => openPostgresPool('mysql://u@h/d', { loadDriver })).toThrow(
      PostgresConnectionStringError,
    )
    expect(loaded).toBe(false)
  })

  it('names the missing optional peer when pg cannot be loaded', async () => {
    const missing = new Error("Cannot find package 'pg'")
    const pool = openPostgresPool('postgres://u@db.example/d', {
      loadDriver: () => Promise.reject(missing),
    })
    const error = await pool.query('SELECT 1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PostgresDriverMissingError)
    expect((error as Error).message).toContain('"pg"')
    expect((error as Error).cause).toBe(missing)
  })

  it('loads the driver on the first query and opens one driver pool with the connection string and an idle-error listener', async () => {
    const created: { connectionString: string; listeners: string[] }[] = []
    class FakePool {
      readonly listeners: string[] = []
      constructor(config: { connectionString: string }) {
        created.push({ connectionString: config.connectionString, listeners: this.listeners })
      }
      on(event: string): void {
        this.listeners.push(event)
      }
      query(): Promise<{ rows: never[] }> {
        return Promise.resolve({ rows: [] })
      }
      connect(): Promise<never> {
        return Promise.reject(new Error('not used'))
      }
      end(): Promise<void> {
        return Promise.resolve()
      }
    }
    const pool = openPostgresPool('postgresql://u@db.example:5433/d?sslmode=require', {
      loadDriver: () => Promise.resolve({ default: { Pool: FakePool } }),
    })
    expect(created).toEqual([])
    await pool.query('SELECT 1')
    await pool.query('SELECT 2')
    expect(created).toEqual([
      {
        connectionString: 'postgresql://u@db.example:5433/d?sslmode=require',
        listeners: ['error'],
      },
    ])
  })
})
