import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { describeChat, sameChat } from '../../src/sessions/session-chat.js'
import {
  createSessionLauncher,
  openSessionSnoozes,
  sessionsCreateTool,
  type SessionChat,
} from '../../src/sessions/index.js'
import { manualClock } from './manual-clock.js'

/**
 * OC-81: a chat a session refers to after the turn ends (a snooze reminder, a created session)
 * carries the account that owns it, so its later messages leave through that account. A record
 * written before accounts existed has none and means the default account.
 */
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function snoozeFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'host-chat-account-'))
  dirs.push(dir)
  return join(dir, 'state', 'snoozes.json')
}

describe('a session chat with an account', () => {
  it('tells two accounts of one chat apart, and a chat with no account is the default account', () => {
    const plain: SessionChat = { platform: 'telegram', channelId: '42', channelType: 'dm' }
    const alerts: SessionChat = { ...plain, account: 'alerts' }
    expect(sameChat(plain, alerts)).toBe(false)
    expect(sameChat(plain, { ...plain, account: 'default' })).toBe(true)
    expect(describeChat(alerts)).toBe('telegram@alerts:dm:42')
    expect(describeChat(plain)).toBe('telegram:dm:42')
  })

  it('loads a snooze stored before accounts existed as the default account, and keeps a stored account', async () => {
    const file = snoozeFile()
    const clock = manualClock()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        snoozes: [
          {
            sessionKey: 'old',
            chat: { platform: 'telegram', channelId: '1', channelType: 'dm' },
            until: clock.now() + 1_000,
            requestedAt: clock.now(),
          },
          {
            sessionKey: 'new',
            chat: { platform: 'telegram', channelId: '2', channelType: 'dm', account: 'alerts' },
            until: clock.now() + 1_000,
            requestedAt: clock.now(),
          },
        ],
      }),
    )
    const sent: SessionChat[] = []
    const snoozes = openSessionSnoozes({
      file,
      clock: clock.now,
      timers: clock.timers,
      write: () => undefined,
      deliver: async (chat) => {
        sent.push(chat)
        return { ok: true }
      },
    })
    snoozes.start()
    await clock.advance(1_000)
    expect(sent).toEqual([
      { platform: 'telegram', channelId: '1', channelType: 'dm' },
      { platform: 'telegram', channelId: '2', channelType: 'dm', account: 'alerts' },
    ])
    snoozes.stop()
  })

  it('writes the account with a new snooze and refuses a stored account that is no account id', async () => {
    const file = snoozeFile()
    const clock = manualClock()
    const open = () =>
      openSessionSnoozes({
        file,
        clock: clock.now,
        timers: clock.timers,
        write: () => undefined,
        deliver: async () => ({ ok: true }),
      })
    const snoozes = open()
    await snoozes.snooze({
      sessionKey: 's',
      chat: { platform: 'slack', channelId: 'C1', channelType: 'group', account: 'work' },
      until: clock.now() + 60_000,
    })
    expect(
      (JSON.parse(readFileSync(file, 'utf8')) as { snoozes: { chat: SessionChat }[] }).snoozes[0]!
        .chat.account,
    ).toBe('work')
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        snoozes: [
          {
            sessionKey: 's',
            chat: { platform: 'slack', channelId: 'C1', channelType: 'group', account: 'Bad Id' },
            until: 1,
            requestedAt: 0,
          },
        ],
      }),
    )
    expect(() => open()).toThrow(/snoozes entry 0 has a chat account that is no account id/)
  })
})

describe('sessions_create with an account', () => {
  it('creates a session in a chat of a named account, and refuses the same chat of another account', async () => {
    const opened: SessionChat[] = []
    const alertsGroup: SessionChat = {
      platform: 'telegram',
      channelId: '-100',
      channelType: 'group',
      account: 'alerts',
    }
    const launcher = createSessionLauncher({
      allowedChats: () => [alertsGroup],
      open: async (target) => {
        opened.push(target)
        return { sessionKey: 'k', sessionId: 'a' }
      },
      start: async () => undefined,
    })
    const tool = sessionsCreateTool({ launcher, originOf: () => undefined })
    const created = JSON.parse(
      String(
        await tool.handler(
          { platform: 'telegram', account: 'alerts', channelType: 'group', channelId: '-100' },
          {},
        ),
      ),
    )
    expect(created).toMatchObject({ ok: true, chat: 'telegram@alerts:group:-100' })
    expect(opened).toEqual([alertsGroup])
    const refused = JSON.parse(
      String(
        await tool.handler({ platform: 'telegram', channelType: 'group', channelId: '-100' }, {}),
      ),
    )
    expect(refused).toMatchObject({ ok: false })
  })
})
