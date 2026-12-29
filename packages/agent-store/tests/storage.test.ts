import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { type AgentStorage, createInMemoryAgentStorage } from '../src/index.js'
import { createPostgresAgentStorage } from '../src/postgres.js'
import { createSqliteAgentStorage } from '../src/sqlite.js'

const version = (agentId: string, instructions: string) => ({
  agentId,
  config: { instructions },
  createdAt: 1_790_000_000_000,
})

function describeStorage(name: string, open: () => AgentStorage): void {
  describe(name, () => {
    it('numbers the versions of an agent and returns what was saved', async () => {
      const storage = open()
      const first = { ...version('support', 'one'), author: 'ana', note: 'the start' }

      expect(await storage.insertAgent(first)).toEqual({ ...first, version: 1 })
      expect(await storage.appendVersion(version('support', 'two'))).toMatchObject({ version: 2 })
      expect(await storage.getAgent('support')).toEqual({
        id: 'support',
        activeVersion: null,
        latestVersion: 2,
        createdAt: first.createdAt,
      })
      expect(await storage.listVersions('support')).toEqual([
        { ...version('support', 'two'), version: 2 },
        { ...first, version: 1 },
      ])
    })

    it('refuses an id that is taken and keeps the agent it has', async () => {
      const storage = open()
      await storage.insertAgent(version('support', 'one'))

      expect(await storage.insertAgent(version('support', 'other'))).toBeUndefined()
      expect(await storage.getVersion('support', 'latest')).toMatchObject({
        version: 1,
        config: { instructions: 'one' },
      })
    })

    it('refuses a version based on one that is no longer the latest', async () => {
      const storage = open()
      await storage.insertAgent(version('support', 'one'))

      expect(await storage.appendVersion(version('nobody', 'x'))).toBeUndefined()
      expect(await storage.appendVersion(version('support', 'two'), 1)).toMatchObject({
        version: 2,
      })
      expect(await storage.appendVersion(version('support', 'late'), 1)).toBeUndefined()
      expect(await storage.listVersions('support')).toHaveLength(2)
    })

    it('forgets an agent with its versions, and its id starts over', async () => {
      const storage = open()
      await storage.insertAgent(version('support', 'one'))
      await storage.appendVersion(version('support', 'two'))

      expect(await storage.deleteAgent('support')).toBe(true)
      expect(await storage.deleteAgent('support')).toBe(false)
      expect(await storage.listVersions('support')).toEqual([])
      expect(await storage.insertAgent(version('support', 'new'))).toMatchObject({ version: 1 })
    })

    it('gives versions saved at once a number each', async () => {
      const storage = open()
      await storage.insertAgent(version('support', 'one'))
      const texts = ['a', 'b', 'c', 'd', 'e']

      const saved = await Promise.all(
        texts.map((text) => storage.appendVersion(version('support', text))),
      )

      expect(saved.map((one) => one?.version).sort((a = 0, b = 0) => a - b)).toEqual([
        2, 3, 4, 5, 6,
      ])
    })

    it('activates only a version that exists', async () => {
      const storage = open()
      await storage.insertAgent(version('support', 'one'))
      await storage.appendVersion(version('support', 'two'))

      expect(await storage.getVersion('support', 'active')).toBeUndefined()
      expect(await storage.setActive('support', 3)).toBeUndefined()
      expect(await storage.setActive('nobody', 1)).toBeUndefined()
      expect(await storage.setActive('support', 1)).toMatchObject({ activeVersion: 1 })
      expect(await storage.getVersion('support', 'active')).toMatchObject({ version: 1 })
      expect(await storage.getVersion('support', 2)).toMatchObject({ version: 2 })
    })

    it('lists the agents by id', async () => {
      const storage = open()
      for (const id of ['b', 'a', 'a-1']) await storage.insertAgent(version(id, 'x'))

      expect((await storage.listAgents()).map(({ id }) => id)).toEqual(['a', 'a-1', 'b'])
    })
  })
}

describeStorage('in-memory agent storage', createInMemoryAgentStorage)

describe('on SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loopzero-agent-store-'))
  const newPath = () => join(directory, `${crypto.randomUUID()}.db`)
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  describeStorage('sqlite agent storage', () => createSqliteAgentStorage({ path: newPath() }))

  it('has what another process saved in the same file', async () => {
    const path = newPath()
    const first = createSqliteAgentStorage({ path })
    const second = createSqliteAgentStorage({ path })
    await first.insertAgent(version('support', 'one'))

    expect(await second.getVersion('support', 'latest')).toEqual({
      ...version('support', 'one'),
      version: 1,
    })
  })
})

const url = process.env.POSTGRES_URL
describe.skipIf(url === undefined)('on PostgreSQL', () => {
  const pool = new pg.Pool({ connectionString: url })
  const prefixes: string[] = []
  const open = (): AgentStorage => {
    const tablePrefix = `t${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
    prefixes.push(tablePrefix)
    return createPostgresAgentStorage({ pool, tablePrefix })
  }
  afterAll(async () => {
    for (const prefix of prefixes) {
      await pool.query(
        `DROP TABLE IF EXISTS ${prefix}_stored_agent_versions, ${prefix}_stored_agents`,
      )
    }
    await pool.end()
  })

  describeStorage('postgres agent storage', open)

  it('creates its tables once when several instances start together', async () => {
    open()
    const tablePrefix = prefixes.at(-1)
    const instances = Array.from({ length: 4 }, () =>
      createPostgresAgentStorage({ pool, tablePrefix }),
    )

    const lists = await Promise.all(instances.map((storage) => storage.listAgents()))

    expect(lists).toEqual([[], [], [], []])
  })
})

it('refuses a table prefix that is not an identifier', () => {
  const pool = { query: () => Promise.reject(new Error('never asked')) }
  expect(() => createPostgresAgentStorage({ pool, tablePrefix: 'a; DROP' })).toThrow(TypeError)
})
