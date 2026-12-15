/**
 * `forkBeforeUserTurn` and `listUserTurns` over a `SessionStore` (memory, Postgres, or any other)
 * rather than the transcript file. The turn they count and cut at is the one the file path uses.
 */
import { InMemorySessionStore, SessionForkError } from 'loopzero-sdk'
import type { SessionStore } from 'loopzero-sdk'
import { beforeEach, describe, expect, it } from 'vitest'

import { forkBeforeUserTurn, listUserTurns } from '../../src/session/session-lifecycle.js'

type StoredRecord = Awaited<ReturnType<SessionStore['readRecords']>>[number]

let store: InMemorySessionStore
let uuids: string[]

/** A chain of records, each one's parent the record before it. */
async function write(sessionId: string, turns: readonly { type: string; text: string }[]) {
  uuids = turns.map((_, i) => `00000000-0000-4000-8000-00000000000${String(i)}`)
  await store.appendRecords(
    sessionId,
    turns.map(
      ({ type, text }, i) =>
        ({
          type,
          uuid: uuids[i],
          parentUuid: i === 0 ? null : uuids[i - 1],
          timestamp: `2026-12-14T10:00:0${String(i)}.000Z`,
          message: { role: type, content: [{ type: 'text', text }] },
        }) as unknown as StoredRecord,
    ),
  )
}

const textsOf = async (sessionId: string): Promise<string[]> =>
  (await store.readRecords(sessionId)).map(
    (record) =>
      (record as unknown as { message: { content: { text: string }[] } }).message.content[0].text,
  )

beforeEach(async () => {
  store = new InMemorySessionStore()
  await write('src', [
    { type: 'user', text: 'first' },
    { type: 'assistant', text: 'reply-1' },
    { type: 'user', text: 'second' },
    { type: 'assistant', text: 'reply-2' },
  ])
})

describe('forkBeforeUserTurn with a session store', () => {
  it('copies the records before the chosen turn and leaves the source as it was', async () => {
    const fork = await forkBeforeUserTurn('src', 'fork', 2, { store })

    expect(fork).toEqual({ recordIndex: 2, selectedText: 'second', copied: 2 })
    expect(await textsOf('fork')).toEqual(['first', 'reply-1'])
    expect(await textsOf('src')).toEqual(['first', 'reply-1', 'second', 'reply-2'])
  })

  it('refuses a destination that already has records', async () => {
    await write('taken', [{ type: 'user', text: 'mine' }])

    await expect(forkBeforeUserTurn('src', 'taken', 2, { store })).rejects.toBeInstanceOf(
      SessionForkError,
    )
    expect(await textsOf('taken')).toEqual(['mine'])
  })

  it('refuses a turn the session does not have', async () => {
    await expect(forkBeforeUserTurn('src', 'fork', 3, { store })).rejects.toThrow(
      /has 2 reachable user turn\(s\)/,
    )
  })

  it('refuses a store that cannot fork, naming the method it lacks', async () => {
    const readOnly: SessionStore = {
      readRecords: (id) => store.readRecords(id),
      appendRecords: (id, records) => store.appendRecords(id, records),
    }
    await expect(forkBeforeUserTurn('src', 'fork', 2, { store: readOnly })).rejects.toThrow(
      /forkRecords/,
    )
  })
})

describe('listUserTurns with a session store', () => {
  it('numbers the same turns forkBeforeUserTurn cuts at', async () => {
    expect(await listUserTurns('src', { store })).toEqual([
      { nth: 1, text: 'first' },
      { nth: 2, text: 'second' },
    ])
  })

  it('resolves to no turns for a session the store never saw', async () => {
    expect(await listUserTurns('absent', { store })).toEqual([])
  })
})
