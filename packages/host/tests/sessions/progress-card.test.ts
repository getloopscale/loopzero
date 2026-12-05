import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  openProgressCards,
  readProgressCardInput,
  type ProgressCard,
} from '../../src/sessions/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const failureOf = (raw: Parameters<typeof readProgressCardInput>[0]): unknown => {
  try {
    return readProgressCardInput(raw)
  } catch (error) {
    return error
  }
}

describe('readProgressCardInput', () => {
  it('keeps the plan and the note, without hidden characters', () => {
    expect(
      readProgressCardInput({
        plan: [
          { step: 'Read​ the logs', status: 'completed' },
          { step: 'Fix', status: 'in_progress' },
        ],
        markdown: 'Found the ‮bug',
      }),
    ).toEqual({
      kind: 'write',
      plan: [
        { step: 'Read the logs', status: 'completed' },
        { step: 'Fix', status: 'in_progress' },
      ],
      markdown: 'Found the bug',
    })
  })

  it('reads no plan and a blank note as a clear', () => {
    expect(readProgressCardInput({})).toEqual({ kind: 'clear' })
    expect(readProgressCardInput({ plan: [], markdown: '  \n' })).toEqual({ kind: 'clear' })
  })

  it.each([
    [
      {
        plan: [
          { step: 'a', status: 'in_progress' },
          { step: 'b', status: 'in_progress' },
        ],
      },
      /at most one plan step may be in_progress/,
    ],
    [
      { plan: Array.from({ length: 51 }, () => ({ step: 'a', status: 'pending' })) },
      /at most 50 steps/,
    ],
    [{ plan: [{ step: 'x'.repeat(513), status: 'pending' }] }, /longer than 512 bytes/],
    [{ plan: [{ step: ' ', status: 'pending' }] }, /has no step text/],
    [{ plan: [{ step: 'a', status: 'done' }] }, /use pending, in_progress or completed/],
    [{ markdown: '\u00e9'.repeat(4097) }, /longer than 8192 bytes/],
  ])('refuses %#', (raw, message) => {
    expect(failureOf(raw)).toMatchObject({
      code: 'invalid_progress_card',
      message: expect.stringMatching(message),
    })
  })
})

describe('openProgressCards', () => {
  const file = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'host-cards-'))
    dirs.push(dir)
    return join(dir, 'cards.json')
  }

  it('replaces the whole card on each write and reads it back after a reopen', async () => {
    const path = file()
    const cards = openProgressCards({ file: path, clock: () => 5 })
    await cards.write(
      's1',
      readProgressCardInput({ plan: [{ step: 'a', status: 'pending' }], markdown: 'first' }),
    )
    await cards.write('s1', readProgressCardInput({ plan: [{ step: 'b', status: 'completed' }] }))
    expect(openProgressCards({ file: path }).read('s1')).toEqual({
      plan: [{ step: 'b', status: 'completed' }],
      markdown: '',
      updatedAt: 5,
    })
  })

  it('tells a subscriber of each change, the clear included', async () => {
    const cards = openProgressCards({ file: file() })
    const seen: (ProgressCard | undefined)[] = []
    const stop = cards.subscribe('s1', (card) => seen.push(card))
    await cards.write('s1', readProgressCardInput({ markdown: 'note' }))
    await cards.write('other', readProgressCardInput({ markdown: 'not mine' }))
    await cards.write('s1', { kind: 'clear' })
    stop()
    await cards.write('s1', readProgressCardInput({ markdown: 'after' }))
    expect(seen.map((card) => card?.markdown)).toEqual(['note', undefined])
    expect(await cards.clear('s1')).toBe(true)
    expect(cards.read('s1')).toBeUndefined()
  })
})
