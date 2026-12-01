import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  openSessionSnoozes,
  readSnoozeTime,
  SessionError,
  SessionStateFileError,
  type SessionChat,
  type SnoozeDeliveryResult,
} from '../../src/sessions/index.js'
import { manualClock } from './manual-clock.js'

const chat: SessionChat = { platform: 'telegram', channelId: '42', channelType: 'dm' }
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(deliverResults: SnoozeDeliveryResult[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'host-snoozes-'))
  dirs.push(dir)
  const file = join(dir, 'state', 'snoozes.json')
  const clock = manualClock()
  const sent: { chat: SessionChat; text: string }[] = []
  const lines: string[] = []
  const open = () =>
    openSessionSnoozes({
      file,
      clock: clock.now,
      timers: clock.timers,
      retryDelayMs: 5_000,
      maxAttempts: 3,
      write: (line) => lines.push(line),
      deliver: async (to, text) => {
        sent.push({ chat: to, text })
        return deliverResults.shift() ?? { ok: true }
      },
    })
  return { file, clock, sent, lines, open }
}

describe('readSnoozeTime', () => {
  it.each([
    ['90s', 90_000],
    ['30m', 1_800_000],
    ['30 minutes', 1_800_000],
    ['2h', 7_200_000],
    ['1d', 86_400_000],
    ['1w', 604_800_000],
  ])('reads the duration %s', (duration, ms) => {
    expect(readSnoozeTime({ duration }, 1_000)).toBe(1_000 + ms)
  })

  it('reads an ISO time with a zone and epoch milliseconds', () => {
    expect(readSnoozeTime({ until: '2026-12-01T15:00:00-03:00' }, 0)).toBe(
      Date.parse('2026-12-01T18:00:00Z'),
    )
    expect(readSnoozeTime({ until: 1_234 }, 0)).toBe(1_234)
  })

  it.each([
    [{ until: '2026-12-01T15:00:00' }, /timezone/],
    [{ duration: 'soon' }, /30m, 2h/],
    [{}, /exactly one/],
    [{ duration: '1h', until: '2026-12-01T15:00:00Z' }, /exactly one/],
  ])('refuses %j as invalid_input', (input, message) => {
    const thrown = (() => {
      try {
        return readSnoozeTime(input, 0)
      } catch (error) {
        return error
      }
    })()
    expect(thrown).toBeInstanceOf(SessionError)
    expect(thrown).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(message) })
  })
})

describe('openSessionSnoozes', () => {
  it('sends one reminder to the chat when the time comes, then forgets the snooze', async () => {
    const { clock, sent, open, file } = fixture()
    const snoozes = open()
    snoozes.start()
    await snoozes.snooze({
      sessionKey: 'telegram-dm-42',
      chat,
      until: clock.now() + 60_000,
      note: 'check the deploy',
    })
    await clock.advance(59_000)
    expect(sent).toEqual([])
    await clock.advance(1_000)
    expect(sent).toEqual([{ chat, text: 'Back from snooze: check the deploy' }])
    await vi.waitFor(() => expect(snoozes.get('telegram-dm-42')).toBeUndefined())
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, snoozes: [] })
  })

  it('keeps a snooze across a restart and fires it at start when its time passed while down', async () => {
    const { clock, sent, open } = fixture()
    const first = open()
    first.start()
    await first.snooze({ sessionKey: 's1', chat, until: clock.now() + 60_000 })
    first.stop()
    await clock.advance(120_000)
    expect(sent).toEqual([])
    const second = open()
    expect(second.list().map((snooze) => snooze.sessionKey)).toEqual(['s1'])
    second.start()
    await clock.settle()
    await clock.advance(0)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toMatch(/^This conversation is back from snooze/)
  })

  it('is cancelled by a user message received after it was asked for, not by the one before', async () => {
    const { clock, sent, open } = fixture()
    const snoozes = open()
    snoozes.start()
    const asked = clock.now()
    await clock.advance(10)
    await snoozes.snooze({ sessionKey: 's1', chat, until: clock.now() + 60_000 })
    expect(await snoozes.userMessage('s1', asked)).toBe(false)
    await clock.advance(10)
    expect(await snoozes.userMessage('s1', clock.now())).toBe(true)
    await clock.advance(120_000)
    expect(sent).toEqual([])
  })

  it('wakes a session early with no reminder', async () => {
    const { clock, sent, open } = fixture()
    const snoozes = open()
    snoozes.start()
    await snoozes.snooze({ sessionKey: 's1', chat, until: clock.now() + 60_000 })
    expect(await snoozes.wake('s1')).toBe(true)
    expect(await snoozes.wake('s1')).toBe(false)
    await clock.advance(120_000)
    expect(sent).toEqual([])
  })

  it('tries an undelivered reminder again, then drops it after the last attempt and says so', async () => {
    const failed = { ok: false, error: { code: 'not_connected' } }
    const { clock, sent, lines, open } = fixture([failed, failed, failed])
    const snoozes = open()
    snoozes.start()
    await snoozes.snooze({ sessionKey: 's1', chat, until: clock.now() + 1_000 })
    await clock.advance(1_000)
    await clock.advance(5_000)
    await clock.advance(5_000)
    expect(sent).toHaveLength(3)
    await vi.waitFor(() => expect(snoozes.get('s1')).toBeUndefined())
    expect(lines.at(-1)).toMatch(
      /s1 was not delivered after 3 attempts \(not_connected\); the snooze is dropped/,
    )
  })

  it('refuses a time that is not in the future or past the longest snooze', async () => {
    const { clock, open } = fixture()
    const snoozes = open()
    await expect(
      snoozes.snooze({ sessionKey: 's1', chat, until: clock.now() }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(
      snoozes.snooze({ sessionKey: 's1', chat, until: clock.now() + 400 * 86_400_000 }),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringMatching(/at most 366 days/),
    })
  })

  it('refuses a malformed file, naming it', () => {
    const { file, open } = fixture()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, snoozes: [{ sessionKey: 's1' }] }))
    expect(() => open()).toThrow(SessionStateFileError)
    expect(() => open()).toThrow(/snoozes\.json: snoozes entry 0 has no until/)
  })
})
