import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { openPostgresPool } from 'loopzero-agents/postgres'
import { afterAll, describe, expect, it } from 'vitest'

import { CHAT_STORAGE_SCHEMA } from '../../src/sessions/chat-storage.js'
import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-131 against a real model and a real PostgreSQL: an owner tells one LoopClaw instance a code
 * word, and a second instance, started on a fresh workspace and state directory that share nothing
 * with the first but `LOOPCLAW_DATABASE`, is asked for it. Only a session read back from PostgreSQL
 * can answer. Runs with LOOPCLAW_LIVE=1, a model and its key, and `LOOPCLAW_LIVE_POSTGRES`, the URL
 * of a server this test may create the `loopclaw_chat` schema in.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const DATABASE = (process.env.LOOPCLAW_LIVE_POSTGRES ?? '').trim()
const processes = chatProcesses('postgres-sessions')
afterAll(() => processes.cleanup())

/** Every file under `dir`, relative, for a check that a directory holds no transcript. */
function filesUnder(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  )
}

describe.skipIf(!LIVE || DATABASE === '')('chat sessions in PostgreSQL (OC-131)', () => {
  it('a second instance with an empty disk resumes the session from PostgreSQL', { timeout: 400_000 }, async () => {
    requireLiveModel()
    const word = `kestrel${randomBytes(2).toString('hex')}`
    const env = { LOOPCLAW_DATABASE: DATABASE, LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_MEMORY: 'off' }

    await processes.chat({ sender: 'live-pg', texts: [`Remember this code word for later: ${word}. Reply with OK only.`], env })
    let workspace = ''
    const [answer] = await processes.chat({
      sender: 'live-pg',
      texts: ['What code word did I give you earlier in this conversation? Reply with the code word only.'],
      env,
      prepare: (paths) => {
        workspace = paths.workspace
      },
    })

    expect(answer ?? '', `reply: ${answer ?? ''}`).toContain(word)
    // The transcript was read from the database: the second workspace holds none.
    expect(filesUnder(workspace).filter((file) => file.endsWith('.jsonl'))).toEqual([])
    const pool = openPostgresPool(DATABASE)
    try {
      const tables = await pool.query<{ table_name: string }>(
        'select table_name from information_schema.tables where table_schema = $1',
        [CHAT_STORAGE_SCHEMA],
      )
      expect(tables.rows.length).toBeGreaterThan(0)
    } finally {
      await pool.end()
    }
  })

  it('keeps the memory search index in PostgreSQL, with no SQLite index on disk', { timeout: 400_000 }, async () => {
    requireLiveModel()
    const roots: string[] = []
    const [, answer] = await processes.chat({
      sender: 'live-pg-memory',
      texts: [
        'My favourite tree is the jacaranda. Please remember that.',
        'Use memory_search to look up my favourite tree, then reply with its name only.',
      ],
      env: { LOOPCLAW_DATABASE: DATABASE, LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_MEMORY: 'on' },
      prepare: (paths) => {
        roots.push(paths.state, paths.workspace, paths.home)
      },
    })

    expect((answer ?? '').toLowerCase()).toContain('jacaranda')
    expect(roots.flatMap((root) => filesUnder(root)).filter((file) => file.endsWith('memory.sqlite'))).toEqual([])
    const pool = openPostgresPool(DATABASE)
    try {
      const chunks = await pool.query<{ count: string }>(`select count(*) as count from ${CHAT_STORAGE_SCHEMA}.memory_index_chunks`)
      expect(Number(chunks.rows[0]?.count)).toBeGreaterThan(0)
    } finally {
      await pool.end()
    }
  })
})
