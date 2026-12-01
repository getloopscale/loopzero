import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { BrowserAccessError, openBrowserSessionStore } from '../../src/browser-access/index.js'

const DAY = 86_400_000
const fileIn = (dir = mkdtempSync(join(tmpdir(), 'browser-sessions-'))): string =>
  join(dir, 'state', 'browser-sessions.json')

describe('openBrowserSessionStore', () => {
  it('verifies a credential it issued and refuses a tampered one', async () => {
    const store = openBrowserSessionStore({ file: fileIn() })
    const { session, credential } = await store.issue({
      kind: 'paired',
      label: 'Firefox on Linux',
      ttlMs: DAY,
    })

    expect(store.verify(credential)).toEqual(session)
    const [prefix, id, secret] = credential.split('.')
    const flipped = `${secret!.slice(0, -1)}${secret!.endsWith('A') ? 'B' : 'A'}`
    expect(store.verify(`${prefix}.${id}.${flipped}`)).toBeUndefined()
    expect(store.verify(`${prefix}.000000000000.${secret}`)).toBeUndefined()
    expect(store.verify('')).toBeUndefined()
    expect(store.verify('not a credential at all')).toBeUndefined()
  })

  it('keeps the file at 0600 in a 0700 directory, holding no credential', async () => {
    const file = fileIn()
    const store = openBrowserSessionStore({ file })
    const { credential } = await store.issue({ kind: 'paired', label: 'x', ttlMs: DAY })

    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(file, '..')).mode & 0o777).toBe(0o700)
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain(credential.split('.')[2])
    expect(text).not.toContain(credential)
  })

  it('refuses a revoked session at once and after a reload', async () => {
    const file = fileIn()
    const store = openBrowserSessionStore({ file })
    const kept = await store.issue({ kind: 'paired', label: 'kept', ttlMs: DAY })
    const gone = await store.issue({ kind: 'telegram', label: 'gone', ttlMs: DAY, subject: '42' })

    expect(await store.revoke(gone.session.id)).toBe(true)
    expect(await store.revoke(gone.session.id)).toBe(false)
    expect(store.verify(gone.credential)).toBeUndefined()

    const reopened = openBrowserSessionStore({ file })
    expect(reopened.verify(gone.credential)).toBeUndefined()
    expect(reopened.verify(kept.credential)?.label).toBe('kept')
    expect(reopened.list().map((s) => s.id)).toEqual([kept.session.id])
  })

  it('refuses an expired session and drops it from the list', async () => {
    let now = 1_000_000
    const store = openBrowserSessionStore({ file: fileIn(), now: () => now })
    const { credential } = await store.issue({ kind: 'paired', label: 'x', ttlMs: 1_000 })
    now += 999
    expect(store.verify(credential)).toBeDefined()
    now += 1
    expect(store.verify(credential)).toBeUndefined()
    expect(store.list()).toEqual([])
  })

  it('saves every one of many issues asked for together', async () => {
    const file = fileIn()
    const store = openBrowserSessionStore({ file })
    const issued = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.issue({ kind: 'paired', label: `b${i}`, ttlMs: DAY }),
      ),
    )
    const reopened = openBrowserSessionStore({ file })
    for (const { credential } of issued) expect(reopened.verify(credential)).toBeDefined()
  })

  it('refuses a file that is not a session file, and leaves it as it is', () => {
    const file = fileIn()
    openBrowserSessionStore({ file })
    writeFileSync(file, '{"version":1,"sessions":[{"id":"nope"}]}')
    expect(() => openBrowserSessionStore({ file })).toThrow(BrowserAccessError)
    writeFileSync(file, 'not json')
    expect(() => openBrowserSessionStore({ file })).toThrow(/is not JSON/)
    expect(readFileSync(file, 'utf8')).toBe('not json')
  })

  it('keeps a label printable, on one line and bounded', async () => {
    const store = openBrowserSessionStore({ file: fileIn() })
    const { session } = await store.issue({
      kind: 'paired',
      label: `a\nb\u0007${'c'.repeat(500)}`,
      ttlMs: DAY,
    })
    expect(session.label.startsWith('a b')).toBe(true)
    expect(session.label.length).toBeLessThanOrEqual(120)
  })
})
