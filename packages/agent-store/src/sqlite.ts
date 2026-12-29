/** `loopzero-agent-store/sqlite`: stored agents in one file, on Node's `node:sqlite`, for an app on one server. */
import { DatabaseSync } from 'node:sqlite'

import type { AgentConfig } from './config.js'
import type { AgentStorage, AgentVersion, NewAgentVersion, StoredAgent } from './storage.js'

export interface SqliteAgentStorageOptions {
  /** The database file, created on first use. Its directory must exist. */
  readonly path: string
}

interface VersionRow {
  agent_id: string
  version: number
  config: string
  author: string | null
  note: string | null
  created_at: number
}

const AGENT =
  'id, active_version AS activeVersion, latest_version AS latestVersion, created_at AS createdAt'

const toVersion = (row: unknown): AgentVersion => {
  const { agent_id, version, config, author, note, created_at } = row as VersionRow
  return {
    agentId: agent_id,
    version,
    config: JSON.parse(config) as AgentConfig,
    ...(author === null ? {} : { author }),
    ...(note === null ? {} : { note }),
    createdAt: created_at,
  }
}

// A row has no prototype; callers get a plain object, as from the other storages.
const toAgent = (row: unknown): StoredAgent => ({ ...(row as StoredAgent) })

/** Agents that outlive the process. Several processes on one machine can share the file. */
export function createSqliteAgentStorage({ path }: SqliteAgentStorageOptions): AgentStorage {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS stored_agents (
      id TEXT PRIMARY KEY, active_version INTEGER, latest_version INTEGER NOT NULL,
      created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS stored_agent_versions (
      agent_id TEXT NOT NULL REFERENCES stored_agents (id) ON DELETE CASCADE, version INTEGER NOT NULL,
      config TEXT NOT NULL, author TEXT, note TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY (agent_id, version)) STRICT;`)
  const addAgent = db.prepare(
    `INSERT INTO stored_agents (id, latest_version, created_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO NOTHING RETURNING latest_version AS version`,
  )
  const nextVersion = db.prepare(
    `UPDATE stored_agents SET latest_version = latest_version + 1
     WHERE id = ? AND latest_version = ifnull(?, latest_version) RETURNING latest_version AS version`,
  )
  const addVersion = db.prepare(
    `INSERT INTO stored_agent_versions (agent_id, version, config, author, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
  )
  const activate = db.prepare(
    `UPDATE stored_agents SET active_version = v.version FROM stored_agent_versions v
     WHERE stored_agents.id = ? AND v.agent_id = stored_agents.id AND v.version = ?
     RETURNING ${AGENT}`,
  )
  const getAgent = db.prepare(`SELECT ${AGENT} FROM stored_agents WHERE id = ?`)
  const listAgents = db.prepare(`SELECT ${AGENT} FROM stored_agents ORDER BY id`)
  const versionWhere = (version: string) =>
    db.prepare(
      `SELECT v.* FROM stored_agent_versions v JOIN stored_agents a ON a.id = v.agent_id
       WHERE v.agent_id = ? AND v.version = ${version}`,
    )
  const active = versionWhere('a.active_version')
  const latest = versionWhere('a.latest_version')
  const numbered = versionWhere('?')
  const listVersions = db.prepare(
    'SELECT * FROM stored_agent_versions WHERE agent_id = ? ORDER BY version DESC',
  )

  const dropAgent = db.prepare('DELETE FROM stored_agents WHERE id = ?')

  /** The number and the version it belongs to are saved together. */
  const save = (
    { agentId, config, author, note, createdAt }: NewAgentVersion,
    take: () => unknown,
  ): AgentVersion | undefined => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const taken = take() as { version: number } | undefined
      const saved =
        taken &&
        toVersion(
          addVersion.get(
            agentId,
            taken.version,
            JSON.stringify(config),
            author ?? null,
            note ?? null,
            createdAt,
          ),
        )
      db.exec('COMMIT')
      return saved
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const rowOf = (agentId: string, which: 'active' | 'latest' | number): unknown => {
    if (typeof which === 'number') return numbered.get(agentId, which)
    return (which === 'active' ? active : latest).get(agentId)
  }

  /* eslint-disable @typescript-eslint/require-await -- `async` turns a throw of SQLite into a rejection */
  return {
    insertAgent: async (added) => save(added, () => addAgent.get(added.agentId, added.createdAt)),
    appendVersion: async (added, basedOn) =>
      save(added, () => nextVersion.get(added.agentId, basedOn ?? null)),
    async setActive(agentId, version) {
      const row = activate.get(agentId, version)
      return row && toAgent(row)
    },
    async getAgent(agentId) {
      const row = getAgent.get(agentId)
      return row && toAgent(row)
    },
    listAgents: async () => listAgents.all().map(toAgent),
    async getVersion(agentId, which) {
      const row = rowOf(agentId, which)
      return row === undefined ? undefined : toVersion(row)
    },
    listVersions: async (agentId) => listVersions.all(agentId).map(toVersion),
    deleteAgent: async (agentId) => dropAgent.run(agentId).changes === 1,
  }
  /* eslint-enable @typescript-eslint/require-await */
}
