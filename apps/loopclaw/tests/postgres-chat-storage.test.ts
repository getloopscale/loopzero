import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions, MemoryIndexStore, SessionStore, UsageRecordStore } from 'loopzero-sdk'
import { PostgresMemoryIndexStore, PostgresSessionStore, PostgresUsageStore } from 'loopzero-storage-postgres'
import { describe, expect, it, vi } from 'vitest'

import { readDatabaseSetting } from '../src/database-setting.js'
import { CHAT_STORAGE_SCHEMA, type ChatStorage, chatStorageOf } from '../src/sessions/chat-storage.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'

const dm = { platform: 'telegram', sender: { id: 'u' }, channel: { type: 'dm', id: 'u' } } as unknown as MessageEvent

function scripted() {
  return {
    send: async () => ({
      stream: async function* () {},
      wait: async () => ({ status: 'finished', result: 'ok' }),
      cancel: async () => undefined,
    }),
    dispose: async () => undefined,
  }
}

/** Stand-ins typed as the SDK's ports, so a change to a published interface fails `tsc` here. */
function fakeStorage(): ChatStorage & { dispose: ReturnType<typeof vi.fn> } {
  return {
    sessionStore: { kind: 'sessions' } as unknown as SessionStore,
    usageStore: { kind: 'usage' } as unknown as UsageRecordStore,
    memoryIndex: { kind: 'index' } as unknown as MemoryIndexStore,
    dispose: vi.fn(async () => undefined),
  }
}

async function openedWith(env: Record<string, string>, storage: ChatStorage): Promise<{ options: AgentOptions[]; disposeAll(): Promise<void> }> {
  const options: AgentOptions[] = []
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'm',
      OPENROUTER_API_KEY: 'k',
      LOOPCLAW_WORKSPACE: mkdtempSync(join(tmpdir(), 'loopclaw-pg-ws-')),
      LOOPCLAW_STATE_DIR: mkdtempSync(join(tmpdir(), 'loopclaw-pg-state-')),
      ...env,
    },
    storage,
    write: () => undefined,
    getOrCreate: async (_id, opened) => {
      options.push(opened)
      return scripted() as never
    },
  })
  await chat.withAgent(dm, async (lease) => {
    await (await lease.agent.send('hi')).wait()
    lease.release()
  })
  return { options, disposeAll: () => chat.sessions.disposeAll() }
}

describe('chat sessions kept in PostgreSQL (OC-131)', () => {
  it('opens each chat agent on the PostgreSQL session, usage and memory index stores', async () => {
    const storage = fakeStorage()

    const { options } = await openedWith({ LOOPCLAW_TRANSCRIPTS: 'on' }, storage)

    expect(options).toHaveLength(1)
    expect(options[0]?.local).toMatchObject({ sessionStore: storage.sessionStore, usageStore: storage.usageStore })
    expect((options[0]?.memory as { index?: { store?: unknown } }).index?.store).toBe(storage.memoryIndex)
  })

  it('keeps a session that keeps no transcript off the database', async () => {
    const storage = fakeStorage()

    const { options } = await openedWith({ LOOPCLAW_TRANSCRIPTS: 'off' }, storage)

    expect(options[0]?.local).not.toHaveProperty('sessionStore')
    expect(options[0]?.local).not.toHaveProperty('usageStore')
  })

  it('closes the stores after the agents, when the sessions stop', async () => {
    const storage = fakeStorage()
    const { disposeAll } = await openedWith({ LOOPCLAW_TRANSCRIPTS: 'on' }, storage)

    await disposeAll()

    expect(storage.dispose).toHaveBeenCalledTimes(1)
  })

  it('builds the stores from LOOPCLAW_DATABASE, in their own schema, and none for the files', () => {
    expect(chatStorageOf(readDatabaseSetting({}))).toBeUndefined()

    const storage = chatStorageOf(readDatabaseSetting({ LOOPCLAW_DATABASE: 'postgres://u:p@127.0.0.1:5432/db' }))

    expect(storage?.sessionStore).toBeInstanceOf(PostgresSessionStore)
    expect(storage?.usageStore).toBeInstanceOf(PostgresUsageStore)
    expect(storage?.memoryIndex).toBeInstanceOf(PostgresMemoryIndexStore)
    expect((storage?.sessionStore as PostgresSessionStore).schemaName).toBe(CHAT_STORAGE_SCHEMA)
  })
})
