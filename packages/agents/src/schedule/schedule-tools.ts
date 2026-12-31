// B-396 — the agent-facing side of the scheduler: the owner creates, lists and cancels jobs in a
// sentence, through these three tools. They go to the owner's agents only (plan D3); a scheduled run
// is never given them.
import { Tool, type CustomTool } from 'loopzero-sdk'
import { z } from 'zod'

import {
  atShorthand,
  EVERY_PREFIX,
  IntervalScheduleError,
  parseScheduleDuration,
  readRunAt,
} from './interval-schedule.js'
import type { ScheduleTarget } from './job-store.js'
import type { Scheduler } from './scheduler.js'

/** How many durable jobs one store holds, unless the caller says otherwise. */
const DEFAULT_MAX_JOBS = 50

export interface CreateScheduleToolsOptions {
  scheduler: Scheduler
  /**
   * The targets a job may use: the ones the host has configured. A bare name is a chat platform; an
   * object describes a target that is not one (`description`, shown to the model) and may replace the
   * default `channelId` text for it (`channelIdHint`). Give this or `target`, not both.
   */
  platforms?: readonly (string | { name: string; description: string; channelIdHint?: string })[]
  /**
   * The one chat every job goes to, the owner's chat the tools were given in: the model names no
   * platform or channel, and lists and cancels only this chat's jobs. Give this or `platforms`.
   */
  target?: ScheduleTarget
  maxJobs?: number
}

const DEFAULT_CHANNEL_TEXT = 'The channel, chat or conversation id on that platform.'

/** When a job runs: exactly one of the three. */
const WHEN = {
  cron: z
    .string()
    .min(1)
    .optional()
    .describe(
      'For a repeating job: a 5-field cron expression (minute hour day month weekday) or @hourly, @daily, @weekly, @monthly, @yearly.',
    ),
  at: z
    .string()
    .min(1)
    .optional()
    .describe(
      'For a job that runs once at a moment: an ISO 8601 instant with its offset, such as 2026-12-09T09:00:00-03:00.',
    ),
  after: z
    .string()
    .min(1)
    .optional()
    .describe(
      'For a job that runs once after a delay from now: a duration such as 30s, 2m, 1h or 1d.',
    ),
}

const COMMON = {
  prompt: z
    .string()
    .min(1)
    .describe('What the scheduled run should do, stated so it can be done with nobody present.'),
  name: z.string().min(1).optional().describe('A short name for the job.'),
  timezone: z
    .string()
    .min(1)
    .optional()
    .describe('An IANA timezone such as Europe/Lisbon, for a cron. Defaults to UTC.'),
  untilDone: z
    .boolean()
    .optional()
    .describe(
      'Only with cron. For a repeating job that waits for one thing, such as an item back in stock: true ends the job by itself after the run that finds it. Leave it out for a job that goes on until it is cancelled.',
    ),
}

function buildScheduleInput(channelText: string) {
  return z.object({
    ...WHEN,
    ...COMMON,
    platform: z.string().min(1).describe('The chat platform the answer is sent to.'),
    channelId: z.string().min(1).describe(channelText),
  })
}

const boundScheduleInput = z.object({ ...WHEN, ...COMMON })

const cancelInput = z.object({ id: z.string().min(1).describe('The id schedule_job returned.') })

/**
 * The cron of a job from the model's `cron`, `at` or `after`, exactly one of them: a one-time job is
 * kept as `@at <instant>`. A string is a refusal for the model to read.
 */
function scheduleOf(
  input: Pick<
    z.infer<typeof boundScheduleInput>,
    'cron' | 'at' | 'after' | 'timezone' | 'untilDone'
  >,
  now: number,
): { cron: string } | { refusal: string } {
  const given = (['cron', 'at', 'after'] as const).filter((key) => input[key] !== undefined)
  if (given.length !== 1) {
    return {
      refusal:
        'give exactly one of cron (repeating), at (once, at an instant) or after (once, after a delay)',
    }
  }
  if (input.cron === undefined) {
    // Kept, the job would look one time and be gone, while the owner was told it goes on.
    if (input.untilDone === true)
      return {
        refusal:
          'at and after run one time, so untilDone does not go with them; to look again and again until something happens give a cron, such as * * * * * for every minute, and for a job that runs once leave untilDone out',
      }
    if (input.timezone !== undefined)
      return { refusal: 'a one-time job takes no timezone; its instant names its offset' }
  }
  try {
    if (input.after !== undefined)
      return { cron: atShorthand(now + parseScheduleDuration(input.after)) }
    if (input.at !== undefined) {
      const at = readRunAt(`@at ${input.at}`)
      if (at === undefined || at <= now)
        return {
          refusal: `${input.at} is in the past; the time now is ${new Date(now).toISOString()}`,
        }
      return { cron: atShorthand(at) }
    }
  } catch (error) {
    if (error instanceof IntervalScheduleError) return { refusal: error.message }
    throw error
  }
  // `@every` jobs (sub-minute steps, self-paced runs) are for hosts, such as a chat's `/loop`; an
  // agent scheduling in a sentence keeps to cron, so it cannot start a run every second. `@at` is
  // written through `at`, which checks the instant is ahead.
  const givenCron = input.cron ?? ''
  const cron = givenCron.trim().toLowerCase()
  if (cron.startsWith(EVERY_PREFIX.trim()))
    return { refusal: 'use a cron expression; @every schedules are not available here' }
  if (cron.startsWith('@at'))
    return { refusal: 'use at or after for a one-time job, not an @at cron' }
  return { cron: givenCron }
}

/**
 * Build `schedule_job`, `list_scheduled_jobs` and `cancel_scheduled_job` over `scheduler`. A job
 * repeats on a cron or runs once (`at` an instant or `after` a delay). Every refusal (a platform
 * outside `platforms`, a cron or timezone the SDK rejects, an instant in the past, a full store) is
 * answered as `{ ok: false, error }` for the model to read, and stores nothing; a missing field is
 * refused by the input schema, which the SDK reports to the model as a tool error. With `target`
 * the tools work on that one chat's jobs only.
 */
export function createScheduleTools(options: CreateScheduleToolsOptions): CustomTool[] {
  const { scheduler, target } = options
  if ((options.platforms === undefined) === (target === undefined)) {
    throw new TypeError('createScheduleTools: give exactly one of platforms or target')
  }
  const platforms = options.platforms ?? []
  const maxJobs = options.maxJobs ?? DEFAULT_MAX_JOBS
  const entries = platforms.map((entry) => (typeof entry === 'string' ? { name: entry } : entry))
  const names = entries.map((entry) => entry.name)
  const listed = names.join(', ')
  const described = entries.filter(
    (entry): entry is { name: string; description: string; channelIdHint?: string } =>
      'description' in entry,
  )
  const hints = described.filter((entry) => entry.channelIdHint !== undefined)
  const channelText =
    hints.length === 0
      ? DEFAULT_CHANNEL_TEXT
      : `${DEFAULT_CHANNEL_TEXT} ${hints
          .map((entry) => `For "${entry.name}": ${String(entry.channelIdHint)}.`)
          .join(' ')}`
  const scheduleInput = target === undefined ? buildScheduleInput(channelText) : boundScheduleInput
  const ours = (job: { target: ScheduleTarget }): boolean =>
    target === undefined ||
    (job.target.platform === target.platform && job.target.channelId === target.channelId)
  // Jobs whose `add` is still awaited: two calls in one turn would both pass a check of the stored
  // jobs alone, so a slot is reserved before the await (review finding F-wire-6).
  let pending = 0

  const scheduleJob = Tool.create({
    name: 'schedule_job',
    description:
      target !== undefined
        ? 'Schedule a prompt to run unattended, repeating on a cron or once (at an instant, or after a delay such as "in 2 minutes"), and send its answer to this chat. ' +
          'Returns JSON: { ok: true, id, nextRunAt } or { ok: false, error }.'
        : 'Schedule a prompt to run unattended, repeating on a cron or once (at an instant, or after a delay), and send its answer to a chat. ' +
          `The platform is one of: ${listed}. ` +
          described.map((entry) => `"${entry.name}" is ${entry.description}. `).join('') +
          'Returns JSON: { ok: true, id, nextRunAt } or { ok: false, error }.',
    inputSchema: scheduleInput,
    handler: async (raw: unknown): Promise<string> => {
      // A missing or malformed field is refused by the SDK's own schema check before this runs.
      const input = scheduleInput.parse(raw) as z.infer<typeof boundScheduleInput> & {
        platform?: string
        channelId?: string
      }
      const where: ScheduleTarget = target ?? {
        // Required by the input schema whenever no `target` is bound.
        platform: input.platform ?? '',
        channelId: input.channelId ?? '',
      }
      if (target === undefined && !names.includes(where.platform)) {
        return refuse(
          `platform ${JSON.stringify(where.platform)} is not configured; use one of: ${listed}`,
        )
      }
      const when = scheduleOf(input, Date.now())
      if ('refusal' in when) return refuse(when.refusal)
      const { cron } = when
      if (scheduler.list().length + pending >= maxJobs)
        return refuse(`the schedule already holds ${String(maxJobs)} jobs`)
      const id = `job-${crypto.randomUUID().slice(0, 8)}`
      pending += 1
      try {
        const { nextRunAt } = await scheduler.add({
          id,
          cron,
          prompt: input.prompt,
          target: where,
          createdAt: Date.now(),
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
          ...(input.untilDone === true ? { untilDone: true } : {}),
        })
        return JSON.stringify({ ok: true, id, nextRunAt })
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error))
      } finally {
        pending -= 1
      }
    },
  })

  const listJobs = Tool.create({
    name: 'list_scheduled_jobs',
    description:
      'List the scheduled jobs. Returns JSON: { jobs: [{ id, name, cron, target: { platform, channelId } }] }.',
    inputSchema: z.object({}),
    handler: (): Promise<string> =>
      Promise.resolve(
        JSON.stringify({
          jobs: scheduler
            .list()
            .filter(ours)
            .map(({ id, name, cron, target: to }) => ({ id, name, cron, target: to })),
        }),
      ),
  })

  const cancelJob = Tool.create({
    name: 'cancel_scheduled_job',
    description:
      'Cancel a scheduled job by id. Returns JSON: { ok: true } or { ok: false, error }.',
    inputSchema: cancelInput,
    handler: async (raw: unknown): Promise<string> => {
      const { id } = cancelInput.parse(raw)
      // Only a stored job: a transient one the host added (the heartbeat) is not the owner's to cancel.
      if (!scheduler.list().some((job) => job.id === id && ours(job))) return refuse('no such job')
      return (await scheduler.cancel(id)) ? JSON.stringify({ ok: true }) : refuse('no such job')
    },
  })

  return [scheduleJob, listJobs, cancelJob]
}

function refuse(error: string): string {
  return JSON.stringify({ ok: false, error })
}
