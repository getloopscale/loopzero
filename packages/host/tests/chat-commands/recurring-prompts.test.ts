import { describe, expect, it } from 'vitest'

import {
  createChatLoops,
  LOOP_USAGE,
  parseLoopCommand,
  parseRecurringInterval,
  RecurringPromptError,
  type RecurringPromptJob,
  type RecurringPromptScheduler,
} from '../../src/chat-commands/index.js'

/** An in-memory scheduler with the port's contract: `add` stores, `cancel` removes and says whether it held the job. */
function memoryScheduler(): RecurringPromptScheduler & {
  readonly jobs: Map<string, RecurringPromptJob>
} {
  const jobs = new Map<string, RecurringPromptJob>()
  return {
    jobs,
    add: async (job) => (jobs.set(job.id, job), { nextRunAt: 1_000 }),
    cancel: async (id) => jobs.delete(id),
    list: () => [...jobs.values()],
  }
}

const chat = { platform: 'telegram', channelId: '42' }
const otherChat = { platform: 'telegram', channelId: '43' }

describe('parseRecurringInterval', () => {
  it.each([
    ['1m', '* * * * *', 1],
    ['5m', '*/5 * * * *', 5],
    ['30 min', '*/30 * * * *', 30],
    ['60m', '0 * * * *', 60],
    ['1h', '0 * * * *', 60],
    ['2hours', '0 */2 * * *', 120],
    ['24h', '0 0 * * *', 1440],
    ['1d', '0 0 * * *', 1440],
  ])('reads %s as the cron %s', (text, cron, minutes) => {
    expect(parseRecurringInterval(text)).toMatchObject({ cron, minutes })
  })

  it.each(['7m', '0m', '5h', '2d', 'soon', '', '5s'])(
    'refuses %j, naming the intervals it keeps',
    (text) => {
      const refusal = (() => {
        try {
          return parseRecurringInterval(text)
        } catch (error) {
          return error
        }
      })()
      expect(refusal).toBeInstanceOf(RecurringPromptError)
      expect(refusal).toMatchObject({ code: 'invalid_interval' })
      expect((refusal as Error).message).toContain('5m')
    },
  )
})

describe('parseLoopCommand', () => {
  it('reads an interval and the prompt after it', () => {
    expect(parseLoopCommand('10m  check the build\nand tell me')).toMatchObject({
      kind: 'start',
      interval: { label: '10m' },
      prompt: 'check the build\nand tell me',
    })
  })

  it('reads list, an empty argument, stop with an id and stop all', () => {
    expect(parseLoopCommand('')).toEqual({ kind: 'list' })
    expect(parseLoopCommand('LIST')).toEqual({ kind: 'list' })
    expect(parseLoopCommand('stop loop-abc123')).toEqual({ kind: 'stop', id: 'loop-abc123' })
    expect(parseLoopCommand('stop all')).toEqual({ kind: 'stop-all' })
  })

  it('reads status as the list, the way OpenClaw names it', () => {
    expect(parseLoopCommand('status')).toEqual({ kind: 'list' })
    expect(parseLoopCommand('Status')).toEqual({ kind: 'list' })
  })

  it('reads a bare stop as stopping every loop of the chat', () => {
    expect(parseLoopCommand('stop')).toEqual({ kind: 'stop-all' })
  })

  it('reads help as a request for the usage', () => {
    expect(parseLoopCommand('help')).toEqual({ kind: 'help' })
  })

  it('names status and a bare stop in its usage line', () => {
    expect(LOOP_USAGE).toContain('/loop status')
    expect(LOOP_USAGE).toContain('/loop stop [<id>|all]')
  })

  it.each(['5m', 'stop a b'])('answers %j with the usage', (arg) => {
    expect(() => parseLoopCommand(arg)).toThrow(LOOP_USAGE)
  })
})

describe('createChatLoops', () => {
  it('stores one durable job per loop, delivered to the chat that started it', async () => {
    const scheduler = memoryScheduler()
    const loops = createChatLoops({ scheduler, clock: () => 7 })

    const started = await loops.start(chat, parseRecurringInterval('5m'), ' say hi ')

    expect(started).toMatchObject({ nextRunAt: 1_000 })
    expect(scheduler.jobs.get(started.id)).toEqual({
      id: started.id,
      name: 'loop 5m',
      cron: '*/5 * * * *',
      prompt: 'say hi',
      target: chat,
      createdAt: 7,
    })
    expect(loops.list(chat)).toEqual([
      { id: started.id, interval: '5m', prompt: 'say hi', createdAt: 7 },
    ])
  })

  it("lets a chat see and stop only its own loops, and leaves the scheduler's other jobs alone", async () => {
    const scheduler = memoryScheduler()
    await scheduler.add({
      id: 'digest',
      cron: '0 8 * * *',
      prompt: 'digest',
      target: chat,
      createdAt: 0,
    })
    const loops = createChatLoops({ scheduler })
    const mine = await loops.start(chat, parseRecurringInterval('1h'), 'mine')
    const theirs = await loops.start(otherChat, parseRecurringInterval('1h'), 'theirs')

    expect(await loops.stop(chat, theirs.id)).toBe(false)
    expect(await loops.stop(chat, 'digest')).toBe(false)
    expect(loops.list(chat).map((loop) => loop.id)).toEqual([mine.id])
    expect(await loops.stop(chat, mine.id)).toBe(true)
    expect(new Set(scheduler.jobs.keys())).toEqual(new Set(['digest', theirs.id]))
  })

  it('stops every loop of a chat at once', async () => {
    const scheduler = memoryScheduler()
    const loops = createChatLoops({ scheduler })
    await loops.start(chat, parseRecurringInterval('1m'), 'a')
    await loops.start(chat, parseRecurringInterval('2m'), 'b')
    await loops.start(otherChat, parseRecurringInterval('2m'), 'c')

    expect(await loops.stopAll(chat)).toBe(2)
    expect(loops.list(chat)).toEqual([])
    expect(loops.list(otherChat)).toHaveLength(1)
  })

  it('refuses a loop past the chat limit, and stores nothing for it', async () => {
    const scheduler = memoryScheduler()
    const loops = createChatLoops({ scheduler, maxPerChat: 1 })
    await loops.start(chat, parseRecurringInterval('1m'), 'a')

    await expect(loops.start(chat, parseRecurringInterval('1m'), 'b')).rejects.toMatchObject({
      code: 'too_many',
    })
    expect(scheduler.jobs.size).toBe(1)
  })
})
