import { join } from 'node:path'

import {
  createJobStore,
  createScheduler,
  type RunResult,
  type ScheduledJob,
  type Scheduler,
} from 'loopzero-agents/tools'
import type { BotRoutineSchedule } from 'loopzero-ui'
import { z } from 'zod'

import type { RoutineView } from '../../shared/bots.js'
import { inWords, toCron } from '../../shared/schedule.js'
import { runBot } from './agent.js'
import { DATA_DIR, jsonFile } from './store.js'
import { findBot } from './team.js'

const runSchema = z.object({
  state: z.enum(['running', 'done', 'failed']),
  at: z.string(),
  error: z.string().optional(),
})
/** How the last run of each routine ended, by routine id. */
const runs = jsonFile<Record<string, z.infer<typeof runSchema>>>(
  'routine-runs.json',
  z.record(z.string(), runSchema),
  () => ({}),
)

const note = (id: string, run: z.infer<typeof runSchema>) =>
  runs.update((all) => ({ ...all, [id]: run }))

async function runRoutine(job: ScheduledJob, prompt: string, signal: AbortSignal) {
  await note(job.id, { state: 'running', at: new Date().toISOString() })
  const result = await answerOf(job, prompt, signal)
  await note(job.id, {
    state: result.ok ? 'done' : 'failed',
    at: new Date().toISOString(),
    ...(result.ok ? {} : { error: result.error }),
  })
  return result
}

async function answerOf(
  job: ScheduledJob,
  prompt: string,
  signal: AbortSignal,
): Promise<RunResult> {
  const bot = await findBot(job.target.channelId)
  if (bot === undefined) return { ok: false, error: 'The bot is no longer in the team.' }
  try {
    const turn = await runBot(bot, { kind: 'routine', name: job.prompt }, prompt, signal)
    return turn.status === 'error'
      ? { ok: false, error: turn.error }
      : { ok: true, text: turn.text }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The scheduler of this process. It hangs off `globalThis` because the daemon that starts it and
 * the routes that change it are loaded apart, and two schedulers would run every routine twice.
 */
const SLOT = Symbol.for('app.bots.scheduler')
const shared = globalThis as { [SLOT]?: Scheduler }

function scheduler(): Scheduler {
  shared[SLOT] ??= createScheduler({
    store: createJobStore(join(DATA_DIR, 'routines.json')),
    run: (prompt, signal, job) =>
      job === undefined
        ? Promise.resolve({ ok: false, error: 'A routine needs a bot.' })
        : runRoutine(job, prompt, signal),
    // The answer is already in the bot's conversation. To also send it to a chat or an inbox, do
    // it here: `text` is what the bot said.
    deliver: () => Promise.resolve({ ok: true }),
  })
  return shared[SLOT]
}

export async function startRoutines(): Promise<() => Promise<void>> {
  // A run that was going when the app closed did not finish.
  await runs.update((all) =>
    Object.fromEntries(
      Object.entries(all).map(([id, run]) => [
        id,
        run.state === 'running'
          ? { ...run, state: 'failed' as const, error: 'The app closed while it was running.' }
          : run,
      ]),
    ),
  )
  const started = scheduler()
  await started.start()
  return async () => {
    delete shared[SLOT]
    await started.stop()
  }
}

const jobsOf = (handle: string) =>
  scheduler()
    .list()
    .filter((job) => job.target.channelId === handle)

export async function routinesOf(handle: string): Promise<RoutineView[]> {
  const last = await runs.read()
  return jobsOf(handle).map((job) => ({
    id: job.id,
    instruction: job.prompt,
    schedule: job.name ?? job.cron,
    ...(job.timezone === undefined ? {} : { timezone: job.timezone }),
    enabled: job.paused !== true,
    ...(last[job.id] === undefined ? {} : { lastRun: last[job.id] }),
  }))
}

export async function addRoutine(
  handle: string,
  routine: { instruction: string; schedule: BotRoutineSchedule; timezone: string },
): Promise<void> {
  await scheduler().add({
    id: crypto.randomUUID(),
    name: inWords(routine.schedule),
    cron: toCron(routine.schedule),
    timezone: routine.timezone,
    prompt: routine.instruction,
    target: { platform: 'app', channelId: handle },
    createdAt: Date.now(),
  })
}

const owns = (handle: string, id: string) => jobsOf(handle).some((job) => job.id === id)

export async function setRoutineEnabled(
  handle: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  if (!owns(handle, id)) return false
  return await (enabled ? scheduler().resume(id) : scheduler().pause(id))
}

/** Start a run now and return: the screen follows it through `lastRun`. */
export function runRoutineNow(handle: string, id: string): boolean {
  if (!owns(handle, id)) return false
  void scheduler().fire(id)
  return true
}

export async function removeRoutine(handle: string, id: string): Promise<boolean> {
  if (!owns(handle, id)) return false
  const removed = await scheduler().cancel(id)
  await runs.update(({ [id]: _gone, ...rest }) => rest)
  return removed
}

export async function removeRoutinesOf(handle: string): Promise<void> {
  for (const job of jobsOf(handle)) await removeRoutine(handle, job.id)
}
