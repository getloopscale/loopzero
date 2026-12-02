import { randomBytes } from 'node:crypto'

import { HostError } from '../host-error.js'

/** A recurring prompt could not be started, or a `/loop` command could not be read. */
export class RecurringPromptError extends HostError {
  constructor(code: 'invalid_interval' | 'usage' | 'too_many', message: string) {
    super(code, message)
    this.name = 'RecurringPromptError'
  }
}

/** How often a recurring prompt runs, as a person wrote it and as a cron expression. */
export interface RecurringInterval {
  /** The interval as written, normalised: `5m`, `2h`, `1d`. */
  readonly label: string
  readonly cron: string
  readonly minutes: number
}

/**
 * The intervals a cron expression repeats evenly: a step that does not divide its unit (`*\/7`
 * minutes) would fire at :56 and again at :00, which is not "every 7 minutes".
 */
const MINUTE_STEPS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30] as const
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const

const accepted = (): string => {
  const minutes = MINUTE_STEPS.map((step) => String(step) + 'm').join(', ')
  const hours = HOUR_STEPS.map((step) => String(step) + 'h').join(', ')
  return `${minutes}, ${hours} or 1d`
}

/**
 * Read an interval such as `5m`, `2h` or `1d` (also `30min`, `1hour`, `1day`). Only intervals a
 * cron expression repeats evenly are accepted, from one minute to one day; anything else is a
 * `RecurringPromptError` (`invalid_interval`) that lists the accepted ones.
 */
export function parseRecurringInterval(text: string): RecurringInterval {
  const match = /^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/i.exec(text.trim())
  const amount = match === null ? Number.NaN : Number(match[1])
  const unit = match?.[2]?.[0]?.toLowerCase()
  if (unit === 'm' && (MINUTE_STEPS as readonly number[]).includes(amount)) {
    return {
      label: `${String(amount)}m`,
      cron: amount === 1 ? '* * * * *' : `*/${String(amount)} * * * *`,
      minutes: amount,
    }
  }
  if (unit === 'm' && amount === 60) return { label: '1h', cron: '0 * * * *', minutes: 60 }
  if (unit === 'h' && (HOUR_STEPS as readonly number[]).includes(amount)) {
    return {
      label: `${String(amount)}h`,
      cron: amount === 1 ? '0 * * * *' : `0 */${String(amount)} * * *`,
      minutes: amount * 60,
    }
  }
  if ((unit === 'h' && amount === 24) || (unit === 'd' && amount === 1))
    return { label: '1d', cron: '0 0 * * *', minutes: 1440 }
  throw new RecurringPromptError(
    'invalid_interval',
    `"${text.trim()}" is not an interval a recurring prompt can keep; use ${accepted()}`,
  )
}

/** What a `/loop` command asks for. */
export type LoopCommand =
  | { readonly kind: 'start'; readonly interval: RecurringInterval; readonly prompt: string }
  | { readonly kind: 'stop'; readonly id: string }
  | { readonly kind: 'stop-all' }
  | { readonly kind: 'list' }
  | { readonly kind: 'help' }

/** The usage line of `/loop`. */
export const LOOP_USAGE =
  'Usage: /loop <interval> <prompt> | /loop status | /loop stop [<id>|all] (a bare stop ends every loop of this chat)'

/**
 * Read the argument of a `/loop` command: `<interval> <prompt>`, `status` or `list` (or nothing),
 * `stop <id>`, `stop all` or a bare `stop` (every loop of the chat, as OpenClaw's `/loop stop`
 * without a name), and `help`. Anything else is a `RecurringPromptError` (`usage`) carrying
 * `LOOP_USAGE`; an interval it cannot keep is `invalid_interval`.
 */
export function parseLoopCommand(arg: string): LoopCommand {
  const text = arg.trim()
  const lowered = text.toLowerCase()
  if (text === '' || lowered === 'list' || lowered === 'status') return { kind: 'list' }
  if (lowered === 'help') return { kind: 'help' }
  const [first = '', ...rest] = text.split(/\s+/)
  if (first.toLowerCase() === 'stop') {
    if (rest.length === 0) return { kind: 'stop-all' }
    const id = rest.join(' ')
    if (rest.length !== 1) throw new RecurringPromptError('usage', LOOP_USAGE)
    return id.toLowerCase() === 'all' ? { kind: 'stop-all' } : { kind: 'stop', id }
  }
  const prompt = text.slice(first.length).trim()
  if (prompt === '') throw new RecurringPromptError('usage', LOOP_USAGE)
  return { kind: 'start', interval: parseRecurringInterval(first), prompt }
}

/** Where a recurring prompt's answers go: one chat of one platform. */
export interface ChatTarget {
  readonly platform: string
  readonly channelId: string
}

/** A job as the scheduler keeps it; `loopzero-agents`' `ScheduledJob` has this shape. */
export interface RecurringPromptJob {
  readonly id: string
  readonly name?: string
  readonly cron: string
  readonly prompt: string
  readonly target: ChatTarget
  readonly createdAt: number
}

/**
 * The scheduler the recurring prompts run on. `loopzero-agents`' `createScheduler` returns one:
 * `add` registers and stores a durable job, `cancel` removes it, `list` reads the stored ones.
 */
export interface RecurringPromptScheduler {
  add(job: RecurringPromptJob): Promise<{ nextRunAt?: number }>
  cancel(id: string): Promise<boolean>
  list(): readonly RecurringPromptJob[]
}

/** One running recurring prompt of a chat. */
export interface ChatLoop {
  readonly id: string
  readonly interval: string
  readonly prompt: string
  readonly createdAt: number
}

export interface ChatLoops {
  /** Start `prompt` every `interval` in the chat `target`; `too_many` past the chat's limit. */
  start(
    target: ChatTarget,
    interval: RecurringInterval,
    prompt: string,
  ): Promise<{ readonly id: string; readonly nextRunAt?: number }>
  /** Stop one of this chat's loops; `false` when the chat has no loop with that id. */
  stop(target: ChatTarget, id: string): Promise<boolean>
  /** Stop every loop of this chat; resolves to how many were stopped. */
  stopAll(target: ChatTarget): Promise<number>
  /** This chat's loops, oldest first. */
  list(target: ChatTarget): readonly ChatLoop[]
}

export interface ChatLoopsOptions {
  readonly scheduler: RecurringPromptScheduler
  /** The most loops one chat may run at once. Default: 10. */
  readonly maxPerChat?: number
  readonly clock?: () => number
}

const LOOP_ID_PREFIX = 'loop-'
const LOOP_NAME_PREFIX = 'loop '

const sameChat = (job: RecurringPromptJob, target: ChatTarget): boolean =>
  job.target.platform === target.platform && job.target.channelId === target.channelId

/**
 * Recurring prompts per chat (`/loop`), on an app's durable scheduler: each loop is one stored
 * job whose answer is delivered to the chat that started it, so loops survive a restart the way
 * the scheduler's other jobs do. A chat sees and stops only its own loops.
 */
export function createChatLoops(options: ChatLoopsOptions): ChatLoops {
  const { scheduler } = options
  const maxPerChat = options.maxPerChat ?? 10
  const clock = options.clock ?? Date.now
  const ofChat = (target: ChatTarget): RecurringPromptJob[] =>
    scheduler
      .list()
      .filter((job) => job.id.startsWith(LOOP_ID_PREFIX) && sameChat(job, target))
      .sort((a, b) => a.createdAt - b.createdAt)
  return {
    async start(target, interval, prompt) {
      if (prompt.trim() === '') throw new RecurringPromptError('usage', LOOP_USAGE)
      if (ofChat(target).length >= maxPerChat) {
        throw new RecurringPromptError(
          'too_many',
          `this chat already runs ${String(maxPerChat)} loops; stop one first`,
        )
      }
      const id = `${LOOP_ID_PREFIX}${randomBytes(3).toString('hex')}`
      const added = await scheduler.add({
        id,
        name: `${LOOP_NAME_PREFIX}${interval.label}`,
        cron: interval.cron,
        prompt: prompt.trim(),
        target: { platform: target.platform, channelId: target.channelId },
        createdAt: clock(),
      })
      return added.nextRunAt === undefined ? { id } : { id, nextRunAt: added.nextRunAt }
    },
    async stop(target, id) {
      if (!ofChat(target).some((job) => job.id === id)) return false
      return scheduler.cancel(id)
    },
    async stopAll(target) {
      let stopped = 0
      for (const job of ofChat(target)) if (await scheduler.cancel(job.id)) stopped += 1
      return stopped
    },
    list(target) {
      return ofChat(target).map((job) => ({
        id: job.id,
        interval:
          job.name?.startsWith(LOOP_NAME_PREFIX) === true
            ? job.name.slice(LOOP_NAME_PREFIX.length)
            : job.cron,
        prompt: job.prompt,
        createdAt: job.createdAt,
      }))
    },
  }
}
