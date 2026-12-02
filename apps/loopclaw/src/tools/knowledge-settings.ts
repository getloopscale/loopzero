import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import {
  createKnowledgeCheckpoints,
  createKnowledgeExtractor,
  createKnowledgeScribe,
  createKnowledgeStore,
  createKnowledgeTools,
  type KnowledgeCheckpoints,
  type KnowledgeExtractionResult,
  type KnowledgeScribe,
  type KnowledgeStore,
} from 'loopzero-agents/tools'

import type { TurnAgent, TurnMessage, TurnRun } from '../agent-port.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import type { GenerateObject } from '../workflows/triage-workflow.js'

/** How the scribe that reads the owner's turns may run (`LOOPCLAW_KNOWLEDGE_SCRIBE*`). */
export interface KnowledgeScribeSettings {
  /** `LOOPCLAW_KNOWLEDGE_SCRIBE`: `on` (the default) or `off`. */
  readonly enabled: boolean
  /** `LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY`: model calls per UTC day at most. Default 200. */
  readonly maxRunsPerDay: number
  /** `LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY`: characters of conversation read per UTC day at most. Default 2 000 000. */
  readonly maxCharsPerDay: number
}

/** The knowledge store `LOOPCLAW_KNOWLEDGE=on` opened at start, its file, the file's checkpoints and the scribe's bounds. */
export interface KnowledgeSettings {
  readonly store: KnowledgeStore
  readonly file: string
  readonly checkpoints: KnowledgeCheckpoints
  readonly scribe: KnowledgeScribeSettings
}

const DEFAULT_SCRIBE_RUNS_PER_DAY = 200
const DEFAULT_SCRIBE_CHARS_PER_DAY = 2_000_000

/**
 * `<workspace>/.loopclaw/knowledge/knowledge.json`. The file has a directory of its own because the
 * checkpoints are a Git repository there (`.loopclaw/knowledge/.git`), which holds that file and
 * the vault's Markdown pages (`.loopclaw/knowledge/vault/`) only, and is never the workspace's own
 * repository.
 */
export function knowledgeFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'knowledge', 'knowledge.json')
}

/**
 * `LOOPCLAW_KNOWLEDGE`: unset or empty is off; `on` opens the knowledge store at start, so a file
 * that cannot be read as knowledge refuses the start (`KnowledgeStoreError`, naming the file)
 * before anything is installed, as the schedule's file does. Any other value is refused, and so is
 * a scribe setting that is not `on`/`off` or a scribe bound that is not a positive integer. Every
 * change is written to the Markdown vault and committed as a checkpoint when `git` is on `PATH`; a
 * vault write or a commit that fails keeps the change and writes one line through `write`.
 */
export function readKnowledgeSettings(
  env: Readonly<Record<string, string | undefined>>,
  workspace: string,
  write: (line: string) => void = () => undefined,
): KnowledgeSettings | undefined {
  const value = env.LOOPCLAW_KNOWLEDGE
  if (value === undefined || value === '') return undefined
  if (value !== 'on') throw new LoopClawConfigError(`LOOPCLAW_KNOWLEDGE must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_KNOWLEDGE' })
  const scribe = readScribeSettings(env)
  const file = knowledgeFile(workspace)
  const checkpoints = createKnowledgeCheckpoints(file)
  const store = createKnowledgeStore(file, {
    vault: {
      onError: (error) => {
        write(`loopclaw-knowledge: vault write failed, the change is kept: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
    checkpoints: {
      history: checkpoints,
      onError: (error) => {
        write(`loopclaw-knowledge: checkpoint failed, the change is kept: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
  })
  return { store, file, checkpoints, scribe }
}

function readScribeSettings(env: Readonly<Record<string, string | undefined>>): KnowledgeScribeSettings {
  const switched = env.LOOPCLAW_KNOWLEDGE_SCRIBE
  if (switched !== undefined && switched !== '' && switched !== 'on' && switched !== 'off') {
    throw new LoopClawConfigError(`LOOPCLAW_KNOWLEDGE_SCRIBE must be "on", "off" or unset, not "${switched}"`, { variable: 'LOOPCLAW_KNOWLEDGE_SCRIBE' })
  }
  return {
    enabled: switched !== 'off',
    maxRunsPerDay: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY', DEFAULT_SCRIBE_RUNS_PER_DAY),
    maxCharsPerDay: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY', DEFAULT_SCRIBE_CHARS_PER_DAY),
  }
}

function positiveInteger(env: Readonly<Record<string, string | undefined>>, variable: string, fallback: number): number {
  const raw = env[variable]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new LoopClawConfigError(`${variable} must be a positive integer, not "${raw}"`, { variable })
  }
  return value
}

/**
 * The six `knowledge_*` tools of a `/control` agent over the one store, or none with knowledge off.
 * A record made in a turn is attributed to that turn's session (`ctx.threadId`).
 */
export function knowledgeTools(settings: KnowledgeSettings | undefined): CustomTool[] {
  return settings === undefined ? [] : createKnowledgeTools({ store: settings.store })
}

/** One log line per extraction: what was kept and skipped, never the words. */
export function extractionLine(conversationId: string, result: KnowledgeExtractionResult): string {
  return `loopclaw-knowledge: ${conversationId}: ${String(result.facts.length)} facts, ${String(result.commitments.length)} commitments, ${String(result.superseded.length)} replaced, ${String(result.skipped.length)} skipped`
}

/** Wraps an agent so each of its finished turns is read by the extractor. */
export type KnowledgeTurns = <A extends TurnAgent>(agent: A, conversationId: string) => A

/**
 * With knowledge on and a JSON-only model call, the scribe that reads the owner's finished turns in
 * the background (OpenClaw's "learn from conversations" scribe, after each turn rather than on a
 * schedule), within the bounds of `settings.scribe` and switched by it. Each extraction is one log
 * line; a failure, or a turn left unread because a bound was reached, is one line too.
 */
export function knowledgeScribe(
  settings: KnowledgeSettings | undefined,
  generate: GenerateObject | undefined,
  write: (line: string) => void,
): KnowledgeScribe | undefined {
  if (settings === undefined || generate === undefined) return undefined
  const extractor = createKnowledgeExtractor({ store: settings.store, generate })
  return createKnowledgeScribe({
    extractor,
    enabled: settings.scribe.enabled,
    maxRunsPerDay: settings.scribe.maxRunsPerDay,
    maxCharsPerDay: settings.scribe.maxCharsPerDay,
    onResult: (result) => {
      if (result.facts.length + result.commitments.length + result.skipped.length > 0) write(extractionLine(result.conversationId, result))
    },
    onError: (error, conversationId) => {
      write(`loopclaw-knowledge: ${conversationId}: extraction failed: ${error instanceof Error ? error.message : String(error)}`)
    },
    onRefused: (reason, conversationId) => {
      if (reason === 'budget_exhausted' || reason === 'queue_full') write(`loopclaw-knowledge: ${conversationId}: turn not read, the scribe's ${reason === 'queue_full' ? 'queue is full' : 'daily budget is used up'}`)
    },
  })
}

/** The wrapper that hands every finished turn of an owner's conversation to `scribe`; none without one. */
export function scribeTurns(scribe: KnowledgeScribe | undefined): KnowledgeTurns | undefined {
  if (scribe === undefined) return undefined
  return (agent, conversationId) => extractAfterTurns(agent, conversationId, scribe)
}

/**
 * {@link knowledgeScribe} and {@link scribeTurns} in one step: the extraction runs after the reply,
 * never delays it, and a failure is one log line: the turn itself already succeeded.
 */
export function knowledgeTurns(
  settings: KnowledgeSettings | undefined,
  generate: GenerateObject | undefined,
  write: (line: string) => void,
): KnowledgeTurns | undefined {
  return scribeTurns(knowledgeScribe(settings, generate, write))
}

/** `agent`, whose finished turns (not steering sends) are handed to the scribe once each. */
export function extractAfterTurns<A extends TurnAgent>(agent: A, conversationId: string, scribe: KnowledgeScribe): A {
  const extract = (user: string, assistant: string): void => {
    scribe.observe({ conversationId, messages: [{ role: 'user', text: user }, { role: 'assistant', text: assistant }] })
  }
  const watch = (run: TurnRun, user: string): TurnRun => {
    let seen = false
    return new Proxy(run, {
      get(target, property) {
        if (property === 'wait') {
          return async () => {
            const outcome = await target.wait()
            if (!seen && outcome.status === 'finished' && typeof outcome.result === 'string' && outcome.result !== '') {
              seen = true
              extract(user, outcome.result)
            }
            return outcome
          }
        }
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
      },
    })
  }
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'send') {
        return async (message: TurnMessage, options?: Parameters<TurnAgent['send']>[1]) => {
          const run = await target.send(message, options)
          // A steer joins a turn already running; that turn's own send is the one extracted.
          return options?.queueMode === 'steer' ? run : watch(run, typeof message === 'string' ? message : message.text)
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
}
