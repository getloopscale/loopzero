/** `loopzero-agent-store/postgres`: stored agents in PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { AgentConfig } from './config.js'
import type { AgentStorage, AgentVersion, StoredAgent } from './storage.js'

export interface PostgresPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

export interface PostgresAgentStorageOptions {
  readonly pool: PostgresPoolLike
  /** Prefix of the tables `<prefix>_stored_agents` and `<prefix>_stored_agent_versions`. Default `loopzero`. */
  readonly tablePrefix?: string
}

interface AgentRow {
  id: string
  active_version: number | null
  latest_version: number
  created_at: string
}

interface VersionRow {
  agent_id: string
  version: number
  config: AgentConfig
  author: string | null
  note: string | null
  created_at: string
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,36}$/

const toAgent = (row: AgentRow): StoredAgent => ({
  id: row.id,
  activeVersion: row.active_version,
  latestVersion: row.latest_version,
  createdAt: Number(row.created_at),
})

const toVersion = (row: VersionRow): AgentVersion => ({
  agentId: row.agent_id,
  version: row.version,
  config: row.config,
  ...(row.author === null ? {} : { author: row.author }),
  ...(row.note === null ? {} : { note: row.note }),
  createdAt: Number(row.created_at),
})

const WHICH = {
  active: 'a.active_version',
  latest: 'a.latest_version',
}

/** Agents every instance on the same database shares. Creates its tables on first use. */
export function createPostgresAgentStorage(options: PostgresAgentStorageOptions): AgentStorage {
  const { pool, tablePrefix: prefix = 'loopzero' } = options
  if (!IDENTIFIER.test(prefix)) {
    throw new TypeError(
      `tablePrefix must be a lowercase SQL identifier of at most 37 characters, got "${prefix}"`,
    )
  }
  const agents = `${prefix}_stored_agents`
  const versions = `${prefix}_stored_agent_versions`

  let migrated: Promise<unknown> | undefined
  const ready = async (): Promise<void> => {
    // One query string without parameters is one transaction, so the lock holds until the tables exist.
    migrated ??= pool.query(
      `SELECT pg_advisory_xact_lock(hashtext('${agents}'));
       CREATE TABLE IF NOT EXISTS ${agents} (
         id TEXT PRIMARY KEY, active_version INTEGER, latest_version INTEGER NOT NULL, created_at BIGINT NOT NULL);
       CREATE TABLE IF NOT EXISTS ${versions} (
         agent_id TEXT NOT NULL REFERENCES ${agents} (id) ON DELETE CASCADE, version INTEGER NOT NULL,
         config JSONB NOT NULL, author TEXT, note TEXT, created_at BIGINT NOT NULL,
         PRIMARY KEY (agent_id, version));`,
    )
    try {
      await migrated
    } catch (error) {
      migrated = undefined
      throw error
    }
  }
  const rowsOf = async <Row>(text: string, values: unknown[] = []): Promise<Row[]> => {
    await ready()
    return (await pool.query(text, values)).rows as Row[]
  }
  const saved = async (text: string, values: unknown[]): Promise<AgentVersion | undefined> => {
    const row = (await rowsOf<VersionRow>(text, values)).at(0)
    return row && toVersion(row)
  }

  return {
    insertAgent: ({ agentId, config, author, note, createdAt }) =>
      saved(
        `WITH agent AS (
           INSERT INTO ${agents} (id, latest_version, created_at) VALUES ($1, 1, $2)
           ON CONFLICT (id) DO NOTHING RETURNING id)
         INSERT INTO ${versions} (agent_id, version, config, author, note, created_at)
         SELECT id, 1, $3::jsonb, $4, $5, $2 FROM agent RETURNING *`,
        [agentId, createdAt, JSON.stringify(config), author ?? null, note ?? null],
      ),
    appendVersion: ({ agentId, config, author, note, createdAt }, basedOn) =>
      saved(
        `WITH agent AS (
           UPDATE ${agents} SET latest_version = latest_version + 1
           WHERE id = $1 AND ($6::integer IS NULL OR latest_version = $6) RETURNING id, latest_version)
         INSERT INTO ${versions} (agent_id, version, config, author, note, created_at)
         SELECT id, latest_version, $3::jsonb, $4, $5, $2 FROM agent RETURNING *`,
        [agentId, createdAt, JSON.stringify(config), author ?? null, note ?? null, basedOn ?? null],
      ),
    async setActive(agentId, version) {
      const rows = await rowsOf<AgentRow>(
        `UPDATE ${agents} SET active_version = $2 WHERE id = $1
           AND EXISTS (SELECT 1 FROM ${versions} WHERE agent_id = $1 AND version = $2) RETURNING *`,
        [agentId, version],
      )
      return rows.map(toAgent).at(0)
    },
    async getAgent(agentId) {
      const rows = await rowsOf<AgentRow>(`SELECT * FROM ${agents} WHERE id = $1`, [agentId])
      return rows.map(toAgent).at(0)
    },
    async listAgents() {
      const rows = await rowsOf<AgentRow>(`SELECT * FROM ${agents} ORDER BY id COLLATE "C"`)
      return rows.map(toAgent)
    },
    getVersion(agentId, which) {
      const numbered = typeof which === 'number'
      return saved(
        `SELECT v.* FROM ${versions} v JOIN ${agents} a ON a.id = v.agent_id
         WHERE v.agent_id = $1 AND v.version = ${numbered ? '$2::integer' : WHICH[which]}`,
        numbered ? [agentId, which] : [agentId],
      )
    },
    async listVersions(agentId) {
      const rows = await rowsOf<VersionRow>(
        `SELECT * FROM ${versions} WHERE agent_id = $1 ORDER BY version DESC`,
        [agentId],
      )
      return rows.map(toVersion)
    },
    async deleteAgent(agentId) {
      const rows = await rowsOf(`DELETE FROM ${agents} WHERE id = $1 RETURNING id`, [agentId])
      return rows.length > 0
    },
  }
}
