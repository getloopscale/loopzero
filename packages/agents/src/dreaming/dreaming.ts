import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import type { CostBreakdown, TokenUsage } from 'loopzero-sdk'

import {
  annotateDiaryEntry,
  appendDiaryEntry,
  DREAM_DIARY_FILE,
  type DreamDiaryEntry,
  FALLBACK_DIARY_TEXT,
  readDiaryEntries,
  renderDiaryEntry,
} from './diary.js'
import { DreamingError } from './errors.js'
import type { DreamingMemory } from './memory.js'
import {
  buildDreamPrompt,
  deepPhase,
  type DeepPolicy,
  type DreamAnswer,
  lightPhase,
  readDreamAnswer,
  remPhase,
} from './phases.js'
import { previewPromotion, saveCandidate, undoPromotions } from './promote.js'
import { redactDreamText } from './redact.js'
import type { DreamPromotion, DreamRunReport, DreamTrigger } from './report.js'
import { checkSchedule, createDreamSchedule } from './schedule.js'
import { type DreamState, readState, releaseLock, takeLock, updateState } from './state.js'
import type { DreamingSource, DreamTrace } from './traces.js'

export type { DreamingMemory, DreamMemoryEntry } from './memory.js'

/** What the model answered, with what the call cost when the provider reported it. */
export interface DreamingModelAnswer {
  readonly text: string
  readonly usage?: TokenUsage
  readonly cost?: CostBreakdown
}

/**
 * One tool-free model call: the prompt in, the answer out. `signal` aborts it when the run times
 * out or the dreaming stops. The same shape as `loopzero-agents/advisor`'s `AdvisorModel`.
 */
export type DreamingModel = (prompt: string, signal: AbortSignal) => Promise<DreamingModelAnswer>

export interface DreamingOptions {
  /** Where `DREAMS.md`, `dreaming-state.json` and the run lock live. */
  readonly dir: string
  readonly sources: readonly DreamingSource[]
  readonly memory: DreamingMemory
  /** Absent: every run is `degraded`, writes a fallback diary entry and saves nothing. */
  readonly model?: DreamingModel
  /** A 5-field cron, an `@hourly`-style shorthand, or `@every <duration>`. Default `0 3 * * *`. */
  readonly schedule?: string
  /** An IANA timezone for a cron schedule. Default UTC. */
  readonly timezone?: string
  /** Whether scheduled runs happen, until `setEnabled` stores a choice. Default true. */
  readonly enabled?: boolean
  /** How far back a run reads. Default 7 days; 1 to 90. */
  readonly lookbackDays?: number
  /** Traces the model is shown at most, the newest. Default 240; 1 to 2000. */
  readonly maxTraces?: number
  /** Characters kept of each trace. Default 280; 40 to 4000. */
  readonly maxTraceChars?: number
  /** Characters of trace text in one prompt. Default 24000; 1000 to 200000. */
  readonly maxPromptChars?: number
  /** Saved memories shown to the model, the newest. Default 100; 0 to 1000. */
  readonly maxMemoriesInPrompt?: number
  /** Replace saved memories a newer fact contradicts (the model names their ids); report, diary and
   * `undo` record the swap. Default false: a run only adds. */
  readonly replaceObsolete?: boolean
  /** Memories one run saves at most. Default 10; 0 to 50 (0: the run only writes the diary). */
  readonly maxPromotions?: number
  /** Distinct traces a memory must cite. Default 3; 1 to 20. */
  readonly minTraces?: number
  /** Distinct sessions those traces must span. Default 2; 1 to 20. */
  readonly minSessions?: number
  /** The lowest score saved. Default 0.6; 0 to 1. */
  readonly minScore?: number
  /** The share of a memory's words its evidence must hold. Default 0.6; 0 to 1. */
  readonly minGrounding?: number
  /** Characters of one memory. Default 300; 20 to 2000. */
  readonly maxMemoryChars?: number
  /** Half-life of the recency weight, in days. Default 14; 1 to 365. */
  readonly recencyHalfLifeDays?: number
  /** How long one run may take, model call included. Default 120000 ms; 1000 to 3600000. */
  readonly timeoutMs?: number
  /** Diary entries kept, the newest. Default 100; 1 to 10000. */
  readonly maxDiaryEntries?: number
  /** Run reports kept in the state file, the newest. Default 50; 1 to 1000. */
  readonly maxRuns?: number
  /** Applied after the built-in secret patterns, to traces and proposals alike (a host's own secret values). */
  readonly redact?: (text: string) => string
  /** Called once per finished run, preview or not. */
  readonly onRun?: (report: DreamRunReport) => void
  /** Where a scheduled run's failure is reported. Default stderr. */
  readonly write?: (line: string) => void
  readonly now?: () => number
}

/** What the operator sees of the dreaming. */
export interface DreamingStatus {
  readonly enabled: boolean
  readonly schedule: string
  readonly timezone?: string
  /** Epoch ms of the next scheduled run, when started and enabled. */
  readonly nextRunAt?: number
  readonly running: boolean
  /** Whether a model is wired; without one every run is degraded. */
  readonly model: boolean
  readonly diaryFile: string
  readonly lastRun?: DreamRunReport
  /** Kept runs, newest first, at most 10. */
  readonly recentRuns: readonly DreamRunReport[]
}

export interface DreamRunOptions {
  /** Ask the model and judge its answer, but write nothing: no memory, no diary, no state. */
  readonly dryRun?: boolean
  readonly trigger?: DreamTrigger
}

/** What `undo` removed. */
export interface DreamUndoResult {
  readonly runId: string
  readonly removed: number
  /** Memories of the run that were already gone. */
  readonly missing: number
  /** Memories the run had replaced, saved again; absent when it replaced none. */
  readonly restored?: number
}

export interface Dreaming {
  /** Register the schedule when enabled. Calling it twice registers once. */
  start(): Promise<void>
  /** Remove the schedule and abort a running run. */
  stop(): Promise<void>
  run(options?: DreamRunOptions): Promise<DreamRunReport>
  /** Remove what the run `runId` saved (default: the newest run that saved something and was not undone). */
  undo(runId?: string): Promise<DreamUndoResult>
  /** Turn scheduled runs on or off; the choice is stored and outlives a restart. */
  setEnabled(enabled: boolean): Promise<DreamingStatus>
  status(): Promise<DreamingStatus>
  /** The newest diary entries, newest first. */
  diary(limit?: number): DreamDiaryEntry[]
}

const STATE_FILE = 'dreaming-state.json'
const LOCK_FILE = 'dreaming.lock'
const DAY_MS = 86_400_000

function bounded(
  name: string,
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const chosen = value ?? fallback
  if (typeof chosen !== 'number' || !Number.isFinite(chosen) || chosen < min || chosen > max)
    throw new DreamingError(
      'DREAMING_CONFIG_INVALID',
      `dreaming: ${name} must be a number from ${String(min)} to ${String(max)}, got ${String(value)}`,
    )
  return chosen
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Dreaming (OpenClaw's background memory consolidation): on a schedule, on `run()`, or as a
 * preview, read the recent conversations of the sources, keep the owner's trusted interactive turns
 * (secrets redacted), find the words that recur, ask the model once for durable memories with the
 * excerpts that back them, save only those that pass every gate, and write one Dream Diary entry.
 * Each run is reported, kept in the state file, and can be undone.
 */
// eslint-disable-next-line max-lines-per-function -- one closure over the run lock, state and schedule; its steps live in phases.ts, promote.ts and diary.ts
export function createDreaming(options: DreamingOptions): Dreaming {
  const schedule = (options.schedule ?? '0 3 * * *').trim()
  const timezone = options.timezone?.trim() === '' ? undefined : options.timezone?.trim()
  const everyMs = checkSchedule(schedule, timezone)
  const lookbackDays = bounded('lookbackDays', options.lookbackDays, 7, 1, 90)
  const maxTraces = bounded('maxTraces', options.maxTraces, 240, 1, 2000)
  const maxTraceChars = bounded('maxTraceChars', options.maxTraceChars, 280, 40, 4000)
  const maxPromptChars = bounded('maxPromptChars', options.maxPromptChars, 24_000, 1000, 200_000)
  const maxMemoriesInPrompt = bounded(
    'maxMemoriesInPrompt',
    options.maxMemoriesInPrompt,
    100,
    0,
    1000,
  )
  const timeoutMs = bounded('timeoutMs', options.timeoutMs, 120_000, 1000, 3_600_000)
  const maxDiaryEntries = bounded('maxDiaryEntries', options.maxDiaryEntries, 100, 1, 10_000)
  const maxRuns = bounded('maxRuns', options.maxRuns, 50, 1, 1000)
  const policy: DeepPolicy = {
    maxPromotions: bounded('maxPromotions', options.maxPromotions, 10, 0, 50),
    minTraces: bounded('minTraces', options.minTraces, 3, 1, 20),
    minSessions: bounded('minSessions', options.minSessions, 2, 1, 20),
    minScore: bounded('minScore', options.minScore, 0.6, 0, 1),
    minGrounding: bounded('minGrounding', options.minGrounding, 0.6, 0, 1),
    maxMemoryChars: bounded('maxMemoryChars', options.maxMemoryChars, 300, 20, 2000),
    recencyHalfLifeDays: bounded('recencyHalfLifeDays', options.recencyHalfLifeDays, 14, 1, 365),
  }
  const hostRedact = options.redact
  const redact = (text: string): string => {
    const once = redactDreamText(text)
    return hostRedact === undefined ? once : hostRedact(once)
  }
  const now = options.now ?? Date.now
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`))
  const stateFile = join(options.dir, STATE_FILE)
  const lockFile = join(options.dir, LOCK_FILE)
  const diaryFile = join(options.dir, DREAM_DIARY_FILE)
  // Refuse an unreadable state at creation, not on the first scheduled night.
  readState(stateFile)

  let running: AbortController | undefined
  let started = false
  let stopped = false
  const enabled = (): boolean => readState(stateFile).enabled ?? options.enabled ?? true

  const saveState = (change: (state: DreamState) => DreamState): void => {
    updateState(stateFile, change)
  }

  const scheduledRun = async (): Promise<void> => {
    if (stopped || running !== undefined || !enabled()) return
    try {
      const report = await run({ trigger: 'schedule' })
      if (report.status === 'failed')
        write(`dreaming: scheduled run ${report.id} failed: ${report.error ?? ''}`)
    } catch (error) {
      write(`dreaming: scheduled run refused: ${errorText(error)}`)
    }
  }

  const timing = createDreamSchedule({
    schedule,
    timezone,
    everyMs,
    now,
    fire: () => scheduledRun(),
  })

  const readTraces = async (since: Date): Promise<DreamTrace[]> => {
    const all: DreamTrace[] = []
    for (const source of options.sources) all.push(...(await source.read(since)))
    return all
  }

  const askModel = async (
    prompt: string,
    signal: AbortSignal,
  ): Promise<{
    answer?: DreamAnswer
    reason?: string
    usage?: TokenUsage
    cost?: CostBreakdown
  }> => {
    if (options.model === undefined) return { reason: 'no model is configured' }
    try {
      const answered = await Promise.race([
        options.model(prompt, signal),
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error(`the model did not answer within ${String(timeoutMs)} ms`))
            },
            { once: true },
          )
        }),
      ])
      const answer = readDreamAnswer(answered.text)
      return {
        ...(answer === undefined
          ? { reason: 'the model answer was not the agreed JSON' }
          : { answer }),
        ...(answered.usage === undefined ? {} : { usage: answered.usage }),
        ...(answered.cost === undefined ? {} : { cost: answered.cost }),
      }
    } catch (error) {
      return { reason: `the model call failed: ${errorText(error)}` }
    }
  }

  const finish = (report: DreamRunReport): DreamRunReport => {
    options.onRun?.(report)
    return report
  }

  /** One run's work; `newest` is the newest trace the model read, the checkpoint an `ok` run advances to. */
  // eslint-disable-next-line complexity -- the run's sequence of early outcomes (skipped, degraded, failed), each a report
  async function dream(
    id: string,
    trigger: DreamTrigger,
    dryRun: boolean,
    controller: AbortController,
  ): Promise<{ report: DreamRunReport; newest?: string }> {
    const startedMs = now()
    const startedAt = new Date(startedMs).toISOString()
    const base = { id, trigger, dryRun, startedAt }
    const empty = {
      tracesRead: 0,
      tracesUsed: 0,
      excluded: { untrusted: 0, origin: 0, duplicate: 0, overCap: 0 },
      themes: [],
      proposed: 0,
      promoted: [],
      rejected: {},
    }
    const state = readState(stateFile)
    const traces = await readTraces(new Date(startedMs - lookbackDays * DAY_MS))
    const light = lightPhase(traces, { maxTraces, maxTraceChars, maxChars: maxPromptChars }, redact)
    const newest = light.kept.reduce<string | undefined>(
      (latest, trace) => (latest === undefined || trace.at > latest ? trace.at : latest),
      undefined,
    )
    const counts = {
      tracesRead: traces.length,
      tracesUsed: light.kept.length,
      excluded: light.excluded,
    }
    if (newest === undefined)
      return {
        report: {
          ...base,
          ...empty,
          ...counts,
          status: 'skipped',
          reason: 'no trusted conversation in the lookback window',
          durationMs: now() - startedMs,
        },
      }
    if (!dryRun && state.checkpoint !== undefined && newest <= state.checkpoint)
      return {
        report: {
          ...base,
          ...empty,
          ...counts,
          status: 'skipped',
          reason: 'nothing new since the last run',
          durationMs: now() - startedMs,
        },
      }
    const themes = remPhase(light.kept, 12)
    const saved = await options.memory.list()
    const memories = saved
      .slice(-maxMemoriesInPrompt)
      .map((entry) => ({ id: entry.id, text: entry.text.slice(0, 400) }))
    const prompt = buildDreamPrompt({
      traces: light.kept,
      themes,
      memories,
      maxPromotions: policy.maxPromotions,
      minTraces: policy.minTraces,
      minSessions: policy.minSessions,
      replaceObsolete: options.replaceObsolete === true,
    })
    const asked = await askModel(prompt, controller.signal)
    const spend = {
      ...(asked.usage === undefined ? {} : { usage: asked.usage }),
      ...(asked.cost === undefined ? {} : { cost: asked.cost }),
    }
    if (asked.answer === undefined) {
      const report: DreamRunReport = {
        ...base,
        ...empty,
        ...counts,
        themes,
        status: 'degraded',
        reason: asked.reason ?? 'no model answer',
        durationMs: now() - startedMs,
        ...spend,
      }
      return { report: { ...report, diary: renderDiaryEntry(report, FALLBACK_DIARY_TEXT) } }
    }
    const judged = deepPhase({
      proposals: asked.answer.memories,
      traces: light.kept,
      memories: saved,
      policy,
      now: startedMs,
      redact,
      replaceObsolete: options.replaceObsolete === true,
    })
    const promoted: DreamPromotion[] = []
    let saveError: string | undefined
    if (!dryRun) {
      // A save that throws stops the run; what was saved before it stays in the report, so undo reaches it.
      try {
        for (const candidate of judged.promoted) {
          if (controller.signal.aborted) break
          promoted.push(await saveCandidate(options.memory, candidate))
        }
      } catch (error) {
        saveError = `saving a memory failed: ${errorText(error)}`
      }
    } else promoted.push(...judged.promoted.map(previewPromotion))
    const narrative = redact(asked.answer.diary).slice(0, 2000).trim() || FALLBACK_DIARY_TEXT
    const report: DreamRunReport = {
      ...base,
      ...counts,
      status: saveError === undefined ? 'ok' : 'failed',
      ...(saveError === undefined ? {} : { error: saveError }),
      themes,
      proposed: asked.answer.memories.length,
      promoted,
      rejected: judged.rejected,
      durationMs: now() - startedMs,
      ...spend,
    }
    return { report: { ...report, diary: renderDiaryEntry(report, narrative) }, newest }
  }

  async function run(runOptions: DreamRunOptions = {}): Promise<DreamRunReport> {
    const dryRun = runOptions.dryRun === true
    const trigger = runOptions.trigger ?? 'manual'
    if (running !== undefined)
      throw new DreamingError('DREAMING_BUSY', 'dreaming: a run is already in progress')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the dreaming `dir` the operator configured
    mkdirSync(options.dir, { recursive: true, mode: 0o700 })
    if (!takeLock(lockFile, now(), timeoutMs + 60_000))
      throw new DreamingError('DREAMING_BUSY', `dreaming: another process holds ${lockFile}`)
    const controller = new AbortController()
    running = controller
    const timeout = setTimeout(() => {
      controller.abort()
    }, timeoutMs)
    const id = `d-${new Date(now()).toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 8)}`
    try {
      let report: DreamRunReport
      let newest: string | undefined
      try {
        ;({ report, newest } = await dream(id, trigger, dryRun, controller))
      } catch (error) {
        if (error instanceof DreamingError) throw error
        report = {
          id,
          trigger,
          dryRun,
          status: 'failed',
          error: errorText(error),
          startedAt: new Date(now()).toISOString(),
          durationMs: 0,
          tracesRead: 0,
          tracesUsed: 0,
          excluded: { untrusted: 0, origin: 0, duplicate: 0, overCap: 0 },
          themes: [],
          proposed: 0,
          promoted: [],
          rejected: {},
        }
      }
      if (dryRun) return finish(report)
      if (report.diary !== undefined) {
        try {
          appendDiaryEntry(diaryFile, report.id, report.diary, maxDiaryEntries)
        } catch (error) {
          report = {
            ...report,
            reason: [report.reason, `the diary was left unchanged: ${errorText(error)}`]
              .filter((part) => part !== undefined)
              .join('; '),
          }
        }
      }
      const kept = report
      const checkpoint = report.status === 'ok' ? newest : undefined
      saveState((state) => ({
        ...state,
        ...(checkpoint === undefined ? {} : { checkpoint }),
        runs: [kept, ...state.runs].slice(0, maxRuns),
      }))
      return finish(report)
    } finally {
      clearTimeout(timeout)
      running = undefined
      releaseLock(lockFile)
    }
  }

  const status = async (): Promise<DreamingStatus> => {
    const state = readState(stateFile)
    const lastRun = state.runs.at(0)
    const next = started && enabled() ? await timing.nextRunAt() : undefined
    return {
      enabled: state.enabled ?? options.enabled ?? true,
      schedule,
      ...(timezone === undefined ? {} : { timezone }),
      ...(next === undefined ? {} : { nextRunAt: next }),
      running: running !== undefined,
      model: options.model !== undefined,
      diaryFile,
      ...(lastRun === undefined ? {} : { lastRun }),
      recentRuns: state.runs.slice(0, 10),
    }
  }

  return {
    async start() {
      if (stopped || started) return
      started = true
      if (enabled()) await timing.register()
    },
    async stop() {
      stopped = true
      started = false
      running?.abort()
      await timing.unregister()
    },
    run,
    async undo(runId) {
      const state = readState(stateFile)
      const target =
        runId === undefined
          ? state.runs.find((entry) => entry.undoneAt === undefined && entry.promoted.length > 0)
          : state.runs.find((entry) => entry.id === runId)
      if (target === undefined)
        throw runId === undefined
          ? new DreamingError(
              'DREAMING_NOTHING_TO_UNDO',
              'dreaming: no kept run saved a memory that is still there',
            )
          : new DreamingError('DREAMING_RUN_NOT_FOUND', `dreaming: no kept run "${runId}"`)
      if (target.undoneAt !== undefined || target.promoted.length === 0)
        throw new DreamingError(
          'DREAMING_NOTHING_TO_UNDO',
          `dreaming: run ${target.id} has nothing to undo`,
        )
      const { removed, restored } = await undoPromotions(options.memory, target.promoted)
      const undoneAt = new Date(now()).toISOString()
      const restoredNote =
        restored === 0 ? '' : ', saved ' + String(restored) + ' replaced ones again'
      saveState((current) => ({
        ...current,
        runs: current.runs.map((entry) =>
          entry.id === target.id ? { ...entry, undoneAt } : entry,
        ),
      }))
      try {
        annotateDiaryEntry(
          diaryFile,
          target.id,
          `- Undone ${undoneAt}: removed ${String(removed)} of ${String(target.promoted.length)} saved memories${restoredNote}.`,
        )
      } catch (error) {
        write(
          `dreaming: the diary entry of ${target.id} was not marked undone: ${errorText(error)}`,
        )
      }
      return {
        runId: target.id,
        removed,
        missing: target.promoted.length - removed,
        ...(restored === 0 ? {} : { restored }),
      }
    },
    async setEnabled(on) {
      saveState((state) => ({ ...state, enabled: on }))
      if (started) {
        if (on) await timing.register()
        else await timing.unregister()
      }
      return status()
    },
    status,
    diary(limit = 20) {
      return readDiaryEntries(diaryFile, Math.max(1, Math.min(limit, maxDiaryEntries)))
    },
  }
}
