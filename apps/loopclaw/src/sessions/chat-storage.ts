// OC-131: under `LOOPCLAW_DATABASE=postgres://...`, the chat sessions keep their transcripts, usage
// records and memory search index in PostgreSQL through `loopzero-storage-postgres`, so an instance
// started on another host with an empty disk resumes them. The stores are the framework's; this file
// only builds them from the setting.
import type { MemoryIndexStore, SessionStore, UsageRecordStore } from 'loopzero-sdk'
import { PostgresMemoryIndexStore, PostgresSessionStore, PostgresUsageStore } from 'loopzero-storage-postgres'

import type { DatabaseSetting } from '../database-setting.js'

/** The PostgreSQL schema of the chat stores, apart from the job and receipt tables. */
export const CHAT_STORAGE_SCHEMA = 'loopclaw_chat'

/** Where the chat agents keep what would otherwise be files under the workspace and memory root. */
export interface ChatStorage {
  readonly sessionStore: SessionStore
  readonly usageStore: UsageRecordStore
  /** The index behind `memory_search`; the facts themselves stay Markdown under the memory root. */
  readonly memoryIndex: MemoryIndexStore
  /** Ends the stores' pools; called once every agent is disposed. */
  dispose(): Promise<void>
}

/**
 * The chat stores for `setting`, or `undefined` while it keeps files. Nothing connects here: each
 * store opens its pool on first use, and its schema is created then. The memory index searches
 * vectors exactly, as the SQLite index does, so `memory_search` answers the same either way.
 */
export function chatStorageOf(setting: DatabaseSetting): ChatStorage | undefined {
  if (setting.engine !== 'postgres') return undefined
  const connection = { connectionString: setting.dsn, schemaName: CHAT_STORAGE_SCHEMA }
  const sessionStore = new PostgresSessionStore(connection)
  const usageStore = new PostgresUsageStore(connection)
  const memoryIndex = new PostgresMemoryIndexStore({ ...connection, vectorIndex: 'exact' })
  return {
    sessionStore,
    usageStore,
    memoryIndex,
    async dispose() {
      const results = await Promise.allSettled([sessionStore.dispose(), usageStore.dispose(), memoryIndex.dispose()])
      const failed = results.find((result) => result.status === 'rejected')
      if (failed !== undefined) throw (failed as PromiseRejectedResult).reason
    },
  }
}
