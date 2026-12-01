import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  openSessionShareStore,
  SessionShareError,
  type SessionSnapshot,
} from '../../src/session-share/index.js'
import { SessionStateFileError } from '../../src/sessions/index.js'

const DAY = 86_400_000
const snapshot = (owner: string, participants: string[] = []): SessionSnapshot => ({
  version: 1,
  title: `Session of ${owner}`,
  source: 'loopclaw',
  owner,
  participants,
  updatedAt: '2026-11-30T10:00:00.000Z',
  messages: [{ role: 'user', text: 'hi' }],
  toolCallCount: 0,
  truncated: false,
})

function fixture(start = Date.parse('2026-11-30T10:00:00Z')) {
  const dir = mkdtempSync(join(tmpdir(), 'session-share-'))
  const clock = { now: start }
  const file = join(dir, 'shares.json')
  return {
    file,
    clock,
    open: (maxEntries?: number) =>
      openSessionShareStore({
        file,
        now: () => clock.now,
        ...(maxEntries === undefined ? {} : { maxEntries }),
      }),
  }
}

describe('openSessionShareStore', () => {
  it('publishes under an unguessable id, keeps it across a reopen, and hides it once expired', async () => {
    const { file, clock, open } = fixture()
    const store = open()
    const share = await store.publish(snapshot('ana'), { ttlMs: DAY, sessionKey: 'telegram:1' })
    expect(share.id).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(share.expiresAt).toBe('2026-12-01T10:00:00.000Z')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const reopened = open()
    expect(reopened.get(share.id)?.snapshot.title).toBe('Session of ana')
    clock.now += DAY
    expect(reopened.get(share.id)).toBeUndefined()
    expect(await reopened.prune()).toBe(1)
    expect(JSON.parse(readFileSync(file, 'utf8')).shares).toEqual([])
  })

  it('revokes one link, and every link of a session', async () => {
    const store = fixture().open()
    const first = await store.publish(snapshot('ana'), { ttlMs: DAY, sessionKey: 's1' })
    await store.publish(snapshot('ana'), { ttlMs: DAY, sessionKey: 's1' })
    const other = await store.publish(snapshot('bo'), { ttlMs: DAY, sessionKey: 's2' })
    expect(await store.revoke(first.id)).toBe(true)
    expect(await store.revoke(first.id)).toBe(false)
    expect(await store.revokeSession('s1')).toBe(1)
    expect(store.list().map((share) => share.id)).toEqual([other.id])
  })

  it('filters the catalog by person and by origin', async () => {
    const store = fixture().open()
    await store.publish(snapshot('ana'), { ttlMs: DAY })
    await store.receive(snapshot('bo', ['ana']), { ttlMs: DAY })
    await store.receive(snapshot('cy'), { ttlMs: DAY })
    expect(
      store
        .list({ person: 'ana' })
        .map((share) => share.snapshot.owner)
        .sort((a, b) => (a ?? '').localeCompare(b ?? '')),
    ).toEqual(['ana', 'bo'])
    expect(store.list({ origin: 'received' })).toHaveLength(2)
    expect(store.list({ person: 'nobody' })).toEqual([])
  })

  it('makes room by dropping the oldest share past maxEntries', async () => {
    const { clock, open } = fixture()
    const store = open(2)
    const oldest = await store.publish(snapshot('a'), { ttlMs: DAY })
    clock.now += 1000
    await store.publish(snapshot('b'), { ttlMs: DAY })
    clock.now += 1000
    await store.publish(snapshot('c'), { ttlMs: DAY })
    expect(store.get(oldest.id)).toBeUndefined()
    expect(store.list()).toHaveLength(2)
  })

  it('refuses a ttl outside 1 minute to 365 days and an id of the wrong shape', async () => {
    const store = fixture().open()
    await expect(store.publish(snapshot('a'), { ttlMs: 1000 })).rejects.toThrow(SessionShareError)
    expect(store.get('../../etc/passwd')).toBeUndefined()
  })

  it('refuses to open a file that does not hold shares', () => {
    const { file, open } = fixture()
    writeFileSync(file, JSON.stringify({ version: 1, shares: [{ id: 'short' }] }))
    expect(() => open()).toThrow(SessionStateFileError)
  })
})
