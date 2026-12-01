/**
 * The agent-facing side of {@link createResearchJobs}: start a research job that runs in the
 * background, look at its progress, read its report, cancel it. The report is also sent to the
 * chat the job names when it ends, so the agent does not have to wait for it.
 */
import { Tool, type CustomTool } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { z } from 'zod'

import type { ScheduleTarget } from '../schedule/job-store.js'

import type { ResearchJob, ResearchJobs } from './research-jobs.js'

/** The run context a tool handler receives from the SDK. */
export interface ResearchJobToolContext {
  readonly threadId?: string
}

export interface CreateResearchJobToolsOptions {
  readonly jobs: ResearchJobs
  /**
   * The chat these tools serve. When set, every job started here sends its report there, and the
   * model is not asked where to send it.
   */
  readonly target?: ScheduleTarget
  /**
   * Without a fixed `target`: the platforms the model may name as `deliver_to_platform` (as
   * `schedule_job` lists them). Empty or absent: reports are only kept, to be read with
   * `deep_research_result`.
   */
  readonly platforms?: readonly string[]
  /** The conversation a job is recorded as asked by. Default: the run's `threadId`. */
  readonly requestedBy?: (ctx: ResearchJobToolContext | undefined) => string | undefined
}

export const RESEARCH_JOB_TOOL_NAMES = [
  'deep_research_start',
  'deep_research_status',
  'deep_research_result',
  'deep_research_cancel',
] as const

const RECENT_JOBS_LISTED = 10
const PROGRESS_SHOWN = 8

type Answer = Record<string, unknown>

/** Build the four `deep_research_*` job tools over `options.jobs`. */
export function createResearchJobTools(options: CreateResearchJobToolsOptions): CustomTool[] {
  const { jobs, target } = options
  const { budget } = jobs
  const platforms = target === undefined ? (options.platforms ?? []) : []
  const requestedBy = options.requestedBy ?? ((ctx) => ctx?.threadId)
  const deliveryFields =
    platforms.length === 0
      ? {}
      : {
          deliver_to_platform: z
            .string()
            .min(1)
            .optional()
            .describe(`Where the report is sent when it is ready: one of ${platforms.join(', ')}.`),
          deliver_to_channel: z
            .string()
            .min(1)
            .optional()
            .describe('The channel, chat or conversation id on that platform.'),
        }
  const startInput = z.object({
    question: z.string().min(1).max(2_000).describe('The research question, stated in full.'),
    max_searches: z
      .number()
      .int()
      .min(1)
      .max(budget.maxSearches)
      .optional()
      .describe(`Searches to run, at most ${String(budget.maxSearches)}.`),
    max_sources: z
      .number()
      .int()
      .min(1)
      .max(budget.maxSources)
      .optional()
      .describe(`Pages or PDFs to read, at most ${String(budget.maxSources)}.`),
    idempotency_key: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('A key of your choice; a repeated start with it returns the same job.'),
    ...deliveryFields,
  })
  const idInput = z.object({
    run_id: z.string().min(1).describe('The run id deep_research_start returned.'),
  })
  const statusInput = z.object({
    run_id: z.string().min(1).optional().describe('One run; omit it to list the recent runs.'),
  })

  const kept =
    platforms.length === 0
      ? 'The report is kept; read it with deep_research_result.'
      : 'Give deliver_to_platform and deliver_to_channel to have the report sent to a chat; otherwise read it with deep_research_result.'
  const delivery =
    target === undefined
      ? kept
      : 'The report is sent to this chat when it is ready, so you do not need to wait for it.'

  const start = Tool.create({
    name: 'deep_research_start',
    description:
      'Start a deep research job that runs in the background: it plans sub-questions, searches, reads web pages and PDFs, keeps only passages that really occur in them, and writes a report where every sentence cites its source. ' +
      `It takes minutes. ${delivery} ` +
      'Returns JSON: { ok: true, run_id, status } or { ok: false, error, message }.',
    inputSchema: startInput,
    handler: (raw: unknown, ctx?: ResearchJobToolContext): Promise<string> =>
      answer(async () => {
        const input = startInput.parse(raw) as z.infer<typeof startInput> & {
          deliver_to_platform?: string
          deliver_to_channel?: string
        }
        const chosen = chosenTarget(
          target,
          platforms,
          input.deliver_to_platform,
          input.deliver_to_channel,
        )
        if ('refusal' in chosen) return chosen.refusal
        const asker = requestedBy(ctx)
        const job = await jobs.start({
          question: input.question,
          budget: {
            ...(input.max_searches === undefined ? {} : { maxSearches: input.max_searches }),
            ...(input.max_sources === undefined ? {} : { maxSources: input.max_sources }),
          },
          ...(chosen.target === undefined ? {} : { target: chosen.target }),
          ...(asker === undefined || asker === '' ? {} : { requestedBy: asker }),
          ...(input.idempotency_key === undefined ? {} : { idempotencyKey: input.idempotency_key }),
        })
        return {
          ok: true,
          run_id: job.id,
          status: job.status,
          delivery:
            job.target === undefined ? 'kept' : `${job.target.platform}:${job.target.channelId}`,
        }
      }),
  })

  const status = Tool.create({
    name: 'deep_research_status',
    description:
      'Show how a research job is going: its status, its latest progress steps and whether its report was delivered; without run_id, the recent jobs. ' +
      'Returns JSON: { ok: true, run } or { ok: true, runs }, or { ok: false, error, message }.',
    inputSchema: statusInput,
    handler: (raw: unknown): Promise<string> =>
      answer(() => {
        const input = statusInput.parse(raw)
        if (input.run_id === undefined) {
          return Promise.resolve({
            ok: true,
            runs: jobs.list().slice(0, RECENT_JOBS_LISTED).map(summary),
          })
        }
        const job = jobs.get(input.run_id)
        if (job === undefined)
          return Promise.resolve(refusal('not_found', `no research run ${input.run_id}`))
        return Promise.resolve({ ok: true, run: summary(job) })
      }),
  })

  const result = Tool.create({
    name: 'deep_research_result',
    description:
      'Read the report of a finished research job: Markdown with [n] citations, its sources and its gaps. ' +
      'Returns JSON: { ok: true, report, sources, gaps, usage } or { ok: false, error, message, status }.',
    inputSchema: idInput,
    handler: (raw: unknown): Promise<string> =>
      answer(() => {
        const input = idInput.parse(raw)
        const job = jobs.get(input.run_id)
        if (job === undefined)
          return Promise.resolve(refusal('not_found', `no research run ${input.run_id}`))
        if (job.status !== 'completed' || job.report === undefined) {
          return Promise.resolve({
            ...refusal(
              'not_finished',
              job.error === undefined
                ? `the run is ${job.status}`
                : `the run ${job.status}: ${job.error.message}`,
            ),
            status: job.status,
          })
        }
        const { markdown, sources, gaps, usage } = job.report
        return Promise.resolve({ ok: true, report: markdown, sources, gaps, usage })
      }),
  })

  const cancel = Tool.create({
    name: 'deep_research_cancel',
    description:
      'Cancel a queued or running research job. Returns JSON: { ok: true, status } or { ok: false, error, message }.',
    inputSchema: idInput,
    handler: (raw: unknown): Promise<string> =>
      answer(async () => {
        const input = idInput.parse(raw)
        const job = await jobs.cancel(input.run_id)
        return { ok: true, status: job.status }
      }),
  })

  return [start, status, result, cancel]
}

function chosenTarget(
  fixed: ScheduleTarget | undefined,
  platforms: readonly string[],
  platform: string | undefined,
  channel: string | undefined,
): { target: ScheduleTarget | undefined } | { refusal: Answer } {
  if (fixed !== undefined) return { target: fixed }
  if (platform === undefined && channel === undefined) return { target: undefined }
  if (platform === undefined || channel === undefined) {
    return {
      refusal: refusal(
        'bad_target',
        'give both deliver_to_platform and deliver_to_channel, or neither',
      ),
    }
  }
  if (!platforms.includes(platform)) {
    return {
      refusal: refusal(
        'bad_target',
        `platform ${JSON.stringify(platform)} is not configured; use one of: ${platforms.join(', ')}`,
      ),
    }
  }
  return { target: { platform, channelId: channel } }
}

function summary(job: ResearchJob): Answer {
  return {
    run_id: job.id,
    question: job.question,
    status: job.status,
    createdAt: new Date(job.createdAt).toISOString(),
    ...(job.endedAt === undefined ? {} : { endedAt: new Date(job.endedAt).toISOString() }),
    attempts: job.attempts,
    progress: job.progress.slice(-PROGRESS_SHOWN).map((entry) => entry.event),
    ...(job.error === undefined ? {} : { error: job.error }),
    ...(job.delivery === undefined ? {} : { delivery: job.delivery }),
    ...(job.report === undefined ? {} : { sources: job.report.sources.length }),
  }
}

/** Runs `work` and answers its value as JSON; a refusal of the jobs becomes `{ ok: false }`, anything else is thrown. */
async function answer(work: () => Promise<Answer>): Promise<string> {
  try {
    return JSON.stringify(await work())
  } catch (error) {
    if (error instanceof LoopZeroAgentError) {
      return JSON.stringify(
        refusal((error.code ?? 'RESEARCH_JOB_FAILED').toLowerCase(), error.message),
      )
    }
    throw error
  }
}

function refusal(error: string, message: string): Answer {
  return { ok: false, error, message }
}
