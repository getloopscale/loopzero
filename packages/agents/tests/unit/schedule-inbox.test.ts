import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ScheduleTarget } from '../../src/schedule/job-store.js'
import {
  createScheduleInboxTool,
  SCHEDULE_INBOX_LIMIT,
  SCHEDULE_INBOX_PLATFORM,
  SCHEDULE_INBOX_TARGET,
  ScheduleInbox,
  ScheduleInboxError,
  withScheduleInbox,
} from '../../src/schedule/schedule-inbox.js'
import type { DeliverPort, DeliveryResult } from '../../src/schedule/scheduler.js'

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'schedule-inbox-'))
  file = join(dir, 'state', 'inbox.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const read = async (inbox: ScheduleInbox, input: Record<string, unknown> = {}) =>
  JSON.parse(String(await createScheduleInboxTool(inbox).handler(input, undefined as never))) as {
    error?: string
    messages: { channelId: string; text: string }[]
  }

describe('ScheduleInbox', () => {
  it('reads a missing file as an empty inbox', () => {
    expect(new ScheduleInbox(file).list()).toEqual([])
  })

  it('stores masked messages in order, in a 0600 file inside a 0700 directory', async () => {
    const inbox = new ScheduleInbox(file, { mask: (text) => text.replace('sk-1', '***') })
    await inbox.add('main', 'one sk-1')
    await inbox.add('other', 'two')
    expect(inbox.list().map((message) => [message.channelId, message.text])).toEqual([
      ['main', 'one ***'],
      ['other', 'two'],
    ])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'state')).mode & 0o777).toBe(0o700)
  })

  it('keeps only the newest messages past its limit', async () => {
    const inbox = new ScheduleInbox(file, { limit: 3 })
    for (const text of ['a', 'b', 'c', 'd', 'e']) await inbox.add('main', text)
    expect(inbox.list().map((message) => message.text)).toEqual(['c', 'd', 'e'])
  })

  it('serializes concurrent writes so none is lost', async () => {
    const inbox = new ScheduleInbox(file)
    await Promise.all(Array.from({ length: 10 }, (_, i) => inbox.add('main', String(i))))
    expect(inbox.list()).toHaveLength(10)
  })

  it('rejects a write whose file cannot be read and keeps accepting later writes', async () => {
    mkdirSync(file, { recursive: true })
    const inbox = new ScheduleInbox(file)
    const failed = inbox.add('main', 'lost')
    await expect(failed).rejects.toBeInstanceOf(ScheduleInboxError)
    await expect(failed).rejects.toMatchObject({ code: 'SCHEDULE_INBOX_UNREADABLE', file })
    rmSync(file, { recursive: true })
    await inbox.add('main', 'kept')
    expect(inbox.list().map((message) => message.text)).toEqual(['kept'])
  })

  it.skipIf(process.getuid?.() === 0)(
    'rejects with SCHEDULE_INBOX_WRITE_FAILED when the directory is read-only',
    async () => {
      mkdirSync(join(dir, 'state'), { mode: 0o500 })
      const inbox = new ScheduleInbox(file)
      await expect(inbox.add('main', 'x')).rejects.toMatchObject({
        name: 'ScheduleInboxError',
        code: 'SCHEDULE_INBOX_WRITE_FAILED',
      })
    },
  )

  it('never overwrites a malformed file', async () => {
    mkdirSync(join(dir, 'state'))
    writeFileSync(file, '{ not json')
    const inbox = new ScheduleInbox(file)
    expect(() => inbox.list()).toThrow(ScheduleInboxError)
    await expect(inbox.add('main', 'x')).rejects.toMatchObject({
      code: 'SCHEDULE_INBOX_UNREADABLE',
    })
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })

  it('refuses a file that is JSON but not a list', () => {
    mkdirSync(join(dir, 'state'))
    writeFileSync(file, '{}')
    expect(() => new ScheduleInbox(file).list()).toThrow(/is not a list/)
  })
})

describe('read_schedule_inbox', () => {
  it('returns the newest messages, filtered by label and capped by limit', async () => {
    const inbox = new ScheduleInbox(file)
    for (const text of ['a', 'b', 'c']) await inbox.add('main', text)
    await inbox.add('other', 'z')
    expect(
      (await read(inbox, { channelId: 'main', limit: 2 })).messages.map((m) => m.text),
    ).toEqual(['b', 'c'])
    expect((await read(inbox)).messages).toHaveLength(4)
  })

  it('answers an unreadable inbox as an error the model can read', async () => {
    mkdirSync(join(dir, 'state'))
    writeFileSync(file, '{ not json')
    expect(await read(new ScheduleInbox(file))).toEqual({
      error: 'the schedule inbox cannot be read',
      messages: [],
    })
  })

  it('names the inbox platform and its limit in its description', () => {
    const tool = createScheduleInboxTool(new ScheduleInbox(file))
    expect(tool.name).toBe('read_schedule_inbox')
    expect(tool.description).toContain(`"${SCHEDULE_INBOX_PLATFORM}"`)
    expect(tool.description).toContain(String(SCHEDULE_INBOX_LIMIT))
    expect(SCHEDULE_INBOX_TARGET.name).toBe(SCHEDULE_INBOX_PLATFORM)
  })
})

describe('withScheduleInbox', () => {
  const chat = () => {
    const sent: [ScheduleTarget, string][] = []
    const deliver: DeliverPort = (target, text) => {
      sent.push([target, text])
      return Promise.resolve<DeliveryResult>({ ok: true })
    }
    return { sent, deliver }
  }

  it('stores inbox answers and hands every other target to the chat delivery', async () => {
    const { sent, deliver } = chat()
    const inbox = new ScheduleInbox(file)
    const port = withScheduleInbox(deliver, inbox)
    expect(await port({ platform: 'inbox', channelId: 'main' }, 'stored')).toEqual({ ok: true })
    expect(await port({ platform: 'telegram', channelId: '42' }, 'sent')).toEqual({ ok: true })
    expect(inbox.list().map((m) => m.text)).toEqual(['stored'])
    expect(sent).toEqual([[{ platform: 'telegram', channelId: '42' }, 'sent']])
  })

  it('reports a failed store as inbox_write_failed and passes the typed error to onError', async () => {
    mkdirSync(file, { recursive: true })
    const errors: ScheduleInboxError[] = []
    const port = withScheduleInbox(chat().deliver, new ScheduleInbox(file), {
      onError: (error) => errors.push(error),
    })
    expect(await port({ platform: 'inbox', channelId: 'main' }, 'x')).toEqual({
      ok: false,
      error: { code: 'inbox_write_failed' },
    })
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toContain(file)
  })
})
