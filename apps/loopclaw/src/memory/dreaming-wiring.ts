import { join } from 'node:path'

import {
  createDreaming,
  type Dreaming,
  type DreamingMemory,
  type DreamingModel,
  DreamingError,
  type DreamRunReport,
  jsonlTurnSource,
} from 'loopzero-agents/dreaming'
import { addMemoryFact, listMemoryFacts, removeMemoryFact } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { OWNER_SCOPE } from './memory-store.js'
import type { MemoryWiring } from './wiring.js'

type Env = Readonly<Record<string, string | undefined>>

/** What `LOOPCLAW_DREAMING*` asks for. */
export interface DreamingSettings {
  readonly enabled: boolean
  readonly schedule: string
  readonly timezone?: string
}

/** Surfaces whose turns no person typed: a scheduled prompt or the heartbeat. */
const SCHEDULED_SURFACES = new Set(['cron', 'schedule', 'scheduled', 'heartbeat', 'automation'])

/**
 * `LOOPCLAW_DREAMING` (`on`, the default while memory is on, or `off`), `LOOPCLAW_DREAMING_SCHEDULE`
 * (a cron or `@every <duration>`, default `0 3 * * *` as in OpenClaw) and
 * `LOOPCLAW_DREAMING_TIMEZONE` (IANA, for a cron). Any other switch value refuses the start.
 */
export function readDreamingSettings(env: Env): DreamingSettings {
  const variable = 'LOOPCLAW_DREAMING'
  const raw = env[variable]?.trim().toLowerCase() ?? ''
  if (raw !== '' && raw !== 'on' && raw !== 'off')
    throw new LoopClawConfigError(`${variable} must be "on" or "off"`, { variable })
  const schedule = env.LOOPCLAW_DREAMING_SCHEDULE?.trim() || '0 3 * * *'
  const timezone = env.LOOPCLAW_DREAMING_TIMEZONE?.trim()
  return { enabled: raw !== 'off', schedule, ...(timezone === undefined || timezone === '' ? {} : { timezone }) }
}

/**
 * The owner's memory partition as the dream reads and writes it, through the SDK's own store
 * functions: the same files, index cleanup and secret redaction an agent's `save_memory` uses.
 */
export function ownerDreamingMemory(memory: MemoryWiring, cwd: string): DreamingMemory {
  const settings = memory.settings(OWNER_SCOPE)
  return {
    list: async () => (await listMemoryFacts(cwd, settings)).map(({ id, text }) => ({ id, text })),
    async add(text) {
      const before = new Set((await listMemoryFacts(cwd, settings)).map((entry) => entry.id))
      await addMemoryFact(cwd, text, settings)
      const added = (await listMemoryFacts(cwd, settings)).find((entry) => entry.removable && !before.has(entry.id))
      if (added === undefined)
        throw new Error(`the memory store kept no new entry for a dreamed memory (${String(text.length)} characters)`)
      return added.id
    },
    remove: (id) => removeMemoryFact(cwd, id, settings),
  }
}

/** One log line per run: how it ended and what it did. Never the conversation text or a memory. */
export function describeDreamRun(report: DreamRunReport): string {
  const tokens =
    report.usage === undefined ? 'tokens n/a' : `tokens in ${String(report.usage.inputTokens)} out ${String(report.usage.outputTokens)}`
  const detail = report.reason ?? report.error
  return `dreaming: run ${report.id} (${report.trigger}${report.dryRun ? ', preview' : ''}) -> ${report.status}${detail === undefined ? '' : `: ${detail}`} (${String(report.tracesUsed)} of ${String(report.tracesRead)} turns, ${String(report.promoted.length)} saved, ${String(report.durationMs)} ms, ${tokens})`
}

export interface LoopClawDreamingOptions {
  readonly env: Env
  readonly memory: MemoryWiring
  /** The agents' working directory: the SDK also reads `<cwd>/.loopzero/memory`. */
  readonly cwd: string
  readonly model: DreamingModel
  /** The instance's own masking of configured secret values, applied after the built-in patterns. */
  readonly redact: (text: string) => string
  readonly write: (line: string) => void
}

/**
 * Dreaming for LoopClaw (OC-153): `loopzero-agents/dreaming` over the owner's turns in
 * `<memory>/turns.jsonl` and the owner's SDK memory, with `DREAMS.md` and the run state beside them.
 * Only rows recorded in the owner's scope are trusted; scheduled surfaces never are interactive.
 * `LOOPCLAW_DREAMING` is the default of the switch: once `/dreaming on|off` or the panel stores a
 * choice, the stored choice wins. A schedule the SDK refuses stops the start, naming the variable.
 */
export function createLoopClawDreaming(options: LoopClawDreamingOptions): Dreaming {
  const settings = readDreamingSettings(options.env)
  try {
    return build(options, settings)
  } catch (error) {
    if (error instanceof DreamingError && error.code === 'DREAMING_CONFIG_INVALID')
      throw new LoopClawConfigError(error.message, { variable: 'LOOPCLAW_DREAMING_SCHEDULE' })
    throw error
  }
}

function build(options: LoopClawDreamingOptions, settings: DreamingSettings): Dreaming {
  const { memory } = options
  return createDreaming({
    dir: join(memory.dir, 'dreaming'),
    sources: [
      jsonlTurnSource({
        file: join(memory.dir, 'turns.jsonl'),
        classify: (row) => ({
          origin: typeof row.surface === 'string' && SCHEDULED_SURFACES.has(row.surface) ? 'scheduled' : 'interactive',
          trusted: row.scope === OWNER_SCOPE,
        }),
      }),
    ],
    memory: ownerDreamingMemory(memory, options.cwd),
    model: options.model,
    schedule: settings.schedule,
    ...(settings.timezone === undefined ? {} : { timezone: settings.timezone }),
    enabled: settings.enabled,
    redact: options.redact,
    onRun: (report) => options.write(describeDreamRun(report)),
    write: options.write,
  })
}
