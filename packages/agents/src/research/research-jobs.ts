/**
 * Deep research as a background job: started by one call that returns at once, observed through
 * events and a persisted record, resumed after a restart, and delivered to the chat that asked.
 *
 * Each job is one JSON file in the jobs directory (mode 0600, written whole through a temporary
 * sibling), holding the job and its receipts: the result of every search, page read and model call
 * the run completed. A job that a stop or a crash interrupted is run again by {@link
 * ResearchJobs.resume}, and the receipts answer every call it had already made, so the resumed run
 * repeats no search, fetch or model call and goes on from where it stopped. Only successes are
 * kept as receipts; a failed call is tried again.
 *
 * Delivery uses the scheduler's {@link DeliverPort}: when the job ends, its report (or its failure)
 * is sent to the job's target, and the record says whether it arrived. A delivery the process did
 * not live to record is sent again on resume, so a report reaches its chat at least once.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   every path is `<directory>/<job id>.json`, with the directory the caller chose and an id this
   module generated or checked against JOB_ID_PATTERN */
import { readdirSync, readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { atomicWriteJson } from 'loopzero-sdk/persistence'
import type { WebSearchCallback, WebSearchResult } from 'loopzero-sdk-tools'

import type { ScheduleTarget } from '../schedule/job-store.js'
import type { DeliverPort } from '../schedule/scheduler.js'

import { DeepResearchConfigError, resolveResearchBudget, runDeepResearch } from './deep-research.js'
import type {
  DeepResearchReport,
  ResearchBudget,
  ResearchGenerate,
  ResearchPage,
  ResearchProgress,
  ResearchReadSource,
  ResolvedResearchBudget,
} from './research-types.js'

export type ResearchJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/** One progress event of a job, with when it happened (epoch milliseconds). */
export interface ResearchJobProgress {
  readonly at: number
  readonly event: ResearchProgress
}

/** Whether the ended job's report reached its target. */
export interface ResearchJobDelivery {
  readonly status: 'pending' | 'delivered' | 'failed'
  readonly at?: number
  /** Why it did not arrive: the deliver port's error code. */
  readonly code?: string
}

/** A research job as it is persisted and reported. */
export interface ResearchJob {
  readonly id: string
  readonly question: string
  readonly budget: ResolvedResearchBudget
  readonly status: ResearchJobStatus
  /** Where the report is sent when the job ends; absent: it is only kept. */
  readonly target?: ScheduleTarget
  /** The conversation that asked, for the record. */
  readonly requestedBy?: string
  readonly idempotencyKey?: string
  readonly createdAt: number
  readonly startedAt?: number
  readonly endedAt?: number
  /** Runs started: 1 for a job that was never interrupted. */
  readonly attempts: number
  /** The latest progress events, oldest first. */
  readonly progress: readonly ResearchJobProgress[]
  readonly report?: DeepResearchReport
  readonly error?: { readonly code: string; readonly message: string }
  readonly delivery?: ResearchJobDelivery
}

export interface ResearchJobRequest {
  readonly question: string
  /** Lowers the jobs' budget for this job; a field above it is refused. */
  readonly budget?: ResearchBudget
  readonly target?: ScheduleTarget
  readonly requestedBy?: string
  /**
   * A start repeated with the same key returns the job the first one made instead of starting
   * another; the same key with another question is refused.
   */
  readonly idempotencyKey?: string
}

/** What a job did, for a progress display or a log line. */
export type ResearchJobEvent =
  | {
      readonly type: 'queued' | 'started' | 'completed' | 'failed' | 'cancelled'
      readonly job: ResearchJob
    }
  | { readonly type: 'progress'; readonly job: ResearchJob; readonly progress: ResearchProgress }
  | { readonly type: 'delivered'; readonly job: ResearchJob }
  | { readonly type: 'undelivered'; readonly job: ResearchJob; readonly code: string }

export interface CreateResearchJobsOptions {
  /** Where the job files are kept; created with mode 0700 on the first write. */
  readonly directory: string
  readonly search: WebSearchCallback
  readonly readSource: ResearchReadSource
  readonly generate: ResearchGenerate
  /** The largest budget a job may use, and the budget of a job that names none. */
  readonly budget?: ResearchBudget
  /** Sends an ended job's report to its target. Without it a job with a target is refused. */
  readonly deliver?: DeliverPort
  /** Jobs run at once; the others wait in order. Default 1. */
  readonly maxConcurrentRuns?: number
  /** Jobs kept; past it the oldest ended jobs are removed. Default 100. */
  readonly maxJobs?: number
  /** Runs one job may start before an interruption fails it. Default 3. */
  readonly maxAttempts?: number
  /** Called for every event. A listener that throws is reported through `write`. */
  readonly onEvent?: (event: ResearchJobEvent) => void
  /** Where a listener failure is reported. Default stderr. */
  readonly write?: (line: string) => void
  /** The clock. Default `Date.now`. */
  readonly now?: () => number
}

export interface ResearchJobs {
  /** The largest budget a job may use. */
  readonly budget: ResolvedResearchBudget
  /** Record the job and start it, or queue it behind the running ones. Resolves once it is saved. */
  start(request: ResearchJobRequest): Promise<ResearchJob>
  get(id: string): ResearchJob | undefined
  /** Every job kept, the newest first. */
  list(): ResearchJob[]
  /** Resolves with the job once it has ended and its delivery was tried. */
  wait(id: string): Promise<ResearchJob>
  /**
   * Stop a queued or running job. Rejects with {@link ResearchJobNotFoundError}, or with
   * {@link ResearchJobStateError} for a job that already ended.
   */
  cancel(id: string): Promise<ResearchJob>
  /**
   * Run again the jobs a previous process left queued or running (a job that has started
   * `maxAttempts` runs fails instead), and send the reports whose delivery was not recorded.
   * Resolves with the number of jobs put back to run. Call it once, when the host starts.
   */
  resume(): Promise<number>
  /** Abort the running jobs and wait for them; they stay `running` on disk for the next `resume`. */
  stop(): Promise<void>
}

/** A job file that cannot be read. Not retryable: it is refused until somebody removes or fixes it. */
export class ResearchJobStoreError extends LoopZeroAgentError {
  override readonly name = 'ResearchJobStoreError'
  readonly file: string

  constructor(file: string, detail: string, options: { cause?: unknown } = {}) {
    super(`${file}: ${detail}`, {
      code: 'RESEARCH_JOB_STORE_INVALID',
      isRetryable: false,
      ...options,
    })
    this.file = file
  }
}

/** No job has this id. */
export class ResearchJobNotFoundError extends LoopZeroAgentError {
  override readonly name = 'ResearchJobNotFoundError'

  constructor(id: string) {
    super(`no research job ${JSON.stringify(id)}`, {
      code: 'RESEARCH_JOB_NOT_FOUND',
      isRetryable: false,
    })
  }
}

/** A request the job's state forbids: cancelling an ended job, reusing a key for another question. */
export class ResearchJobStateError extends LoopZeroAgentError {
  override readonly name = 'ResearchJobStateError'

  constructor(detail: string) {
    super(detail, { code: 'RESEARCH_JOB_STATE', isRetryable: false })
  }
}

const STORE_VERSION = 1
const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
const MAX_PROGRESS_KEPT = 50
const JOB_ID_PATTERN = /^research-[0-9a-f]{8}$/
const ENDED: ReadonlySet<ResearchJobStatus> = new Set(['completed', 'failed', 'cancelled'])

interface Entry {
  job: ResearchJob
  readonly receipts: Map<string, unknown>
  writes: Promise<void>
}

interface Running {
  readonly controller: AbortController
  readonly done: Promise<void>
}

/**
 * Open the jobs kept in `options.directory`, reading every file synchronously so a host can refuse
 * its start on a bad one ({@link ResearchJobStoreError}, naming the file) before it installs
 * anything. Nothing runs until {@link ResearchJobs.start} or {@link ResearchJobs.resume}.
 */
export function createResearchJobs(options: CreateResearchJobsOptions): ResearchJobs {
  const ceiling = resolveResearchBudget(options.budget)
  const maxConcurrent = positive('maxConcurrentRuns', options.maxConcurrentRuns ?? 1)
  const maxJobs = positive('maxJobs', options.maxJobs ?? 100)
  const maxAttempts = positive('maxAttempts', options.maxAttempts ?? 3)
  const now = options.now ?? Date.now
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`))
  const { directory } = options
  const entries = new Map<string, Entry>()
  for (const loaded of loadJobs(directory)) {
    entries.set(loaded.job.id, { ...loaded, writes: Promise.resolve() })
  }
  const queue: string[] = []
  const running = new Map<string, Running>()
  const cancelled = new Set<string>()
  const waiters = new Map<string, ((job: ResearchJob) => void)[]>()
  let stopped = false

  const fileOf = (id: string): string => join(directory, `${id}.json`)

  /** Saved in order per job; nothing is written once `stop()` began, so a later process owns the file. */
  const save = (entry: Entry): Promise<void> => {
    const snapshot = {
      version: STORE_VERSION,
      job: entry.job,
      receipts: Object.fromEntries(entry.receipts),
    }
    entry.writes = entry.writes.then(async () => {
      if (stopped) return
      await mkdir(directory, { recursive: true, mode: DIRECTORY_MODE })
      await atomicWriteJson(fileOf(entry.job.id), snapshot, { mode: FILE_MODE })
    })
    return entry.writes
  }

  const update = (entry: Entry, change: Partial<ResearchJob>): Promise<void> => {
    entry.job = { ...entry.job, ...change }
    return save(entry)
  }

  const emit = (event: ResearchJobEvent): void => {
    if (options.onEvent === undefined) return
    try {
      options.onEvent(event)
    } catch (error) {
      write(
        `research jobs: an event listener failed on ${event.type} of ${event.job.id}: ${messageOf(error)}`,
      )
    }
  }

  const settle = (entry: Entry): void => {
    for (const resolve of waiters.get(entry.job.id) ?? []) resolve(entry.job)
    waiters.delete(entry.job.id)
  }

  const deliver = async (entry: Entry): Promise<void> => {
    const { job } = entry
    if (job.target === undefined || options.deliver === undefined || stopped) return
    let code: string | undefined
    try {
      const result = await options.deliver(job.target, deliveryText(job))
      code = result.ok ? undefined : (result.error?.code ?? 'unknown')
    } catch (error) {
      code = `deliver_threw: ${messageOf(error)}`
    }
    await update(entry, {
      delivery:
        code === undefined
          ? { status: 'delivered', at: now() }
          : { status: 'failed', at: now(), code },
    })
    emit(
      code === undefined
        ? { type: 'delivered', job: entry.job }
        : { type: 'undelivered', job: entry.job, code },
    )
  }

  const prune = async (): Promise<void> => {
    if (entries.size <= maxJobs) return
    const ended = [...entries.values()]
      .filter((entry) => ENDED.has(entry.job.status) && !running.has(entry.job.id))
      .sort((a, b) => (a.job.endedAt ?? 0) - (b.job.endedAt ?? 0))
    for (const entry of ended.slice(0, entries.size - maxJobs)) {
      await entry.writes
      entries.delete(entry.job.id)
      await rm(fileOf(entry.job.id), { force: true })
    }
  }

  const finish = async (entry: Entry, change: Partial<ResearchJob>): Promise<void> => {
    const ends =
      change.status !== 'cancelled' &&
      entry.job.target !== undefined &&
      options.deliver !== undefined
    await update(entry, {
      ...change,
      endedAt: now(),
      ...(ends ? { delivery: { status: 'pending' } } : {}),
    })
    emit({ type: change.status as 'completed' | 'failed' | 'cancelled', job: entry.job })
    if (ends) await deliver(entry)
    await prune()
    settle(entry)
  }

  const memo = async <T>(entry: Entry, key: string, work: () => Promise<T>): Promise<T> => {
    if (entry.receipts.has(key)) return entry.receipts.get(key) as T
    const value = await work()
    if (!stopped) {
      entry.receipts.set(key, value)
      await save(entry)
    }
    return value
  }

  const execute = async (entry: Entry, signal: AbortSignal): Promise<void> => {
    const { job } = entry
    const search: WebSearchCallback = (query, count) =>
      memo<WebSearchResult[]>(entry, `search:${String(count)}:${query}`, () =>
        options.search(query, count),
      )
    const readSource: ResearchReadSource = (url, readSignal) =>
      memo<ResearchPage>(entry, `read:${url}`, async () => {
        const page = await options.readSource(url, readSignal)
        // Only this much of a page is ever examined, so only this much is kept.
        const text = page.text.slice(0, job.budget.maxCharsPerSource)
        return page.title === undefined ? { text } : { text, title: page.title }
      })
    const generate: ResearchGenerate = async (prompt, schema, generateSignal) =>
      memo(entry, `generate:${await sha256(prompt)}`, () =>
        options.generate(prompt, schema, generateSignal),
      )
    try {
      const report = await runDeepResearch({
        question: job.question,
        search,
        readSource,
        generate,
        budget: job.budget,
        signal,
        now,
        onProgress: (event) => {
          if (stopped) return
          const progress = [...entry.job.progress, { at: now(), event }].slice(-MAX_PROGRESS_KEPT)
          void update(entry, { progress }).catch((error: unknown) => {
            write(`research jobs: ${job.id}: saving progress failed: ${messageOf(error)}`)
          })
          emit({ type: 'progress', job: entry.job, progress: event })
        },
      })
      await finish(entry, { status: 'completed', report })
    } catch (error) {
      // A stop leaves the job `running` on disk, for the next process to resume.
      if (stopped && !cancelled.has(job.id)) return
      if (cancelled.has(job.id)) {
        await finish(entry, { status: 'cancelled' })
        return
      }
      const code =
        error instanceof LoopZeroAgentError
          ? (error.code ?? 'RESEARCH_JOB_FAILED')
          : 'RESEARCH_JOB_FAILED'
      await finish(entry, { status: 'failed', error: { code, message: messageOf(error) } })
    }
  }

  const launch = (entry: Entry): void => {
    const controller = new AbortController()
    const started = update(entry, {
      status: 'running',
      startedAt: now(),
      attempts: entry.job.attempts + 1,
    }).then(() => {
      emit({ type: 'started', job: entry.job })
      return execute(entry, controller.signal)
    })
    const done = started
      .catch((error: unknown) => {
        // The job's own file could not be written: report it and leave the job to the next resume.
        write(`research jobs: ${entry.job.id}: ${messageOf(error)}`)
      })
      .finally(() => {
        running.delete(entry.job.id)
        pump()
      })
    running.set(entry.job.id, { controller, done })
  }

  const pump = (): void => {
    while (!stopped && running.size < maxConcurrent && queue.length > 0) {
      const entry = entries.get(queue.shift() ?? '')
      // `running`: a job a previous process left mid-run, put back by `resume`.
      if (entry?.job.status === 'queued' || entry?.job.status === 'running') launch(entry)
    }
  }

  return {
    budget: ceiling,
    async start(request) {
      if (stopped) throw new ResearchJobStateError('the research jobs are stopped; no job starts')
      const question = request.question.trim()
      if (question.length === 0) throw new DeepResearchConfigError('the question is empty')
      if (request.idempotencyKey !== undefined) {
        const held = [...entries.values()].find(
          (e) => e.job.idempotencyKey === request.idempotencyKey,
        )
        if (held !== undefined) {
          if (held.job.question !== question) {
            throw new ResearchJobStateError(
              `idempotency key ${JSON.stringify(request.idempotencyKey)} already started job ${held.job.id} for another question`,
            )
          }
          return held.job
        }
      }
      if (request.target !== undefined && options.deliver === undefined) {
        throw new DeepResearchConfigError(
          'a job target was given but the research jobs have no deliver port',
        )
      }
      const budget = resolveResearchBudget({ ...ceiling, ...definedOnly(request.budget ?? {}) })
      for (const [key, value] of Object.entries(budget) as [
        keyof ResolvedResearchBudget,
        number,
      ][]) {
        if (value > ceiling[key]) {
          throw new DeepResearchConfigError(
            `budget.${key} ${String(value)} is above the limit ${String(ceiling[key])}`,
          )
        }
      }
      const job: ResearchJob = {
        id: newJobId(entries),
        question,
        budget,
        status: 'queued',
        createdAt: now(),
        attempts: 0,
        progress: [],
        ...(request.target === undefined ? {} : { target: request.target }),
        ...(request.requestedBy === undefined ? {} : { requestedBy: request.requestedBy }),
        ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
      }
      const entry: Entry = { job, receipts: new Map(), writes: Promise.resolve() }
      entries.set(job.id, entry)
      try {
        await save(entry)
      } catch (error) {
        entries.delete(job.id)
        throw error
      }
      emit({ type: 'queued', job })
      queue.push(job.id)
      pump()
      // The job as recorded: it may already be starting.
      return job
    },
    get: (id) => entries.get(id)?.job,
    list: () => [...entries.values()].map((e) => e.job).sort((a, b) => b.createdAt - a.createdAt),
    wait(id) {
      const entry = entries.get(id)
      if (entry === undefined) return Promise.reject(new ResearchJobNotFoundError(id))
      const ended = ENDED.has(entry.job.status) && entry.job.delivery?.status !== 'pending'
      if (ended) return Promise.resolve(entry.job)
      return new Promise((resolve) => {
        waiters.set(id, [...(waiters.get(id) ?? []), resolve])
      })
    },
    async cancel(id) {
      const entry = entries.get(id)
      if (entry === undefined) throw new ResearchJobNotFoundError(id)
      if (ENDED.has(entry.job.status)) {
        throw new ResearchJobStateError(`research job ${id} already ended ${entry.job.status}`)
      }
      cancelled.add(id)
      const run = running.get(id)
      if (run !== undefined) {
        run.controller.abort(new Error('research job cancelled'))
        await run.done
      } else {
        const index = queue.indexOf(id)
        if (index !== -1) queue.splice(index, 1)
        await finish(entry, { status: 'cancelled' })
      }
      return entry.job
    },
    async resume() {
      if (stopped) return 0
      let resumed = 0
      const held = [...entries.values()].sort((a, b) => a.job.createdAt - b.job.createdAt)
      for (const entry of held) {
        const { job } = entry
        if (running.has(job.id) || queue.includes(job.id)) continue
        if (job.status === 'queued' || job.status === 'running') {
          if (job.attempts >= maxAttempts) {
            await finish(entry, {
              status: 'failed',
              error: {
                code: 'RESEARCH_JOB_INTERRUPTED',
                message: `the job was interrupted ${String(job.attempts)} times; the limit is ${String(maxAttempts)}`,
              },
            })
            continue
          }
          queue.push(job.id)
          resumed += 1
        } else if (job.delivery?.status === 'pending') {
          await deliver(entry)
          settle(entry)
        }
      }
      pump()
      return resumed
    },
    async stop() {
      if (stopped) return
      stopped = true
      const runs = [...running.values()]
      for (const run of runs) run.controller.abort(new Error('research jobs stopped'))
      await Promise.all(runs.map((run) => run.done))
      await Promise.all([...entries.values()].map((entry) => entry.writes.catch(() => undefined)))
    },
  }
}

/**
 * The jobs kept in `directory`, newest first, read without running anything: for a command that
 * shows a job's progress or report from another process. Throws {@link ResearchJobStoreError} for a
 * file that cannot be read as a job.
 */
export function listResearchJobs(directory: string): ResearchJob[] {
  return loadJobs(directory)
    .map((loaded) => loaded.job)
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** What a job's target receives when it ends. */
export function deliveryText(job: ResearchJob): string {
  if (job.status === 'completed' && job.report !== undefined) {
    return `Research finished (${job.id}): ${job.question}\n\n${job.report.markdown}`
  }
  return `Research failed (${job.id}): ${job.question}\n${job.error?.message ?? job.status}`
}

function loadJobs(directory: string): { job: ResearchJob; receipts: Map<string, unknown> }[] {
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names
    .filter((name) => name.endsWith('.json') && JOB_ID_PATTERN.test(name.slice(0, -'.json'.length)))
    .map((name) => readJobFile(join(directory, name), name.slice(0, -'.json'.length)))
}

function readJobFile(
  file: string,
  id: string,
): { job: ResearchJob; receipts: Map<string, unknown> } {
  const fail = (detail: string): never => {
    throw new ResearchJobStoreError(file, detail)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return fail(`not JSON (${messageOf(error)})`)
  }
  if (!isRecord(parsed)) return fail('not a JSON object')
  if (parsed.version !== STORE_VERSION) {
    fail(`unknown version ${JSON.stringify(parsed.version)} (expected ${String(STORE_VERSION)})`)
  }
  const job = parsed.job
  if (!isRecord(job)) return fail('has no job')
  if (job.id !== id) fail(`holds job ${JSON.stringify(job.id)}, not ${id}`)
  if (typeof job.question !== 'string' || job.question.length === 0) fail('has no question')
  if (!['queued', 'running', 'completed', 'failed', 'cancelled'].includes(job.status as string)) {
    fail(`has an unknown status ${JSON.stringify(job.status)}`)
  }
  if (typeof job.createdAt !== 'number' || typeof job.attempts !== 'number')
    fail('has no createdAt or attempts')
  if (!Array.isArray(job.progress)) fail('has no progress array')
  try {
    resolveResearchBudget(job.budget as ResearchBudget)
  } catch (error) {
    fail(`has a bad budget (${messageOf(error)})`)
  }
  if (job.status === 'completed' && !isRecord(job.report)) fail('is completed without a report')
  const receipts = parsed.receipts
  if (!isRecord(receipts)) return fail('has no receipts object')
  return { job: job as unknown as ResearchJob, receipts: new Map(Object.entries(receipts)) }
}

function newJobId(taken: ReadonlyMap<string, unknown>): string {
  for (;;) {
    const id = `research-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`
    if (!taken.has(id)) return id
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function definedOnly(budget: ResearchBudget): ResearchBudget {
  return Object.fromEntries(Object.entries(budget).filter(([, value]) => value !== undefined))
}

function positive(field: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new DeepResearchConfigError(`${field} must be a positive integer, got ${String(value)}`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
