import { dirname, join } from 'node:path'

import type { CustomTool, Plugin } from 'loopzero-sdk'
import {
  createKnowledgeCheckpoints,
  createKnowledgeExtractor,
  createKnowledgeIndex,
  createKnowledgeRecallPlugin,
  createKnowledgeScribe,
  createKnowledgeStore,
  createKnowledgeTools,
  KNOWLEDGE_INDEX_FILE,
  type KnowledgeCheckpoints,
  type KnowledgeExtractionResult,
  type KnowledgeIndex,
  type KnowledgeRecallDiagnostic,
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

/** How recall from the store runs in the owner's direct chats (`LOOPCLAW_KNOWLEDGE_RECALL*`). */
export interface KnowledgeRecallSettings {
  /** `LOOPCLAW_KNOWLEDGE_RECALL_ITEMS`: records one turn gets at most. Default 6. */
  readonly maxItems: number
  /** `LOOPCLAW_KNOWLEDGE_RECALL_CHARS`: characters one turn gets at most. Default 1500. */
  readonly maxChars: number
  /** `LOOPCLAW_KNOWLEDGE_RECALL_TIMEOUT_MS`: how long recall may take before the turn goes on without it. Default 200. */
  readonly timeoutMs: number
}

/**
 * The knowledge store `LOOPCLAW_KNOWLEDGE=on` opened at start, its file, the file's checkpoints, the
 * scribe's bounds and, with `LOOPCLAW_KNOWLEDGE_RECALL=on`, the search index and recall's bounds.
 */
export interface KnowledgeSettings {
  readonly store: KnowledgeStore
  readonly file: string
  readonly checkpoints: KnowledgeCheckpoints
  readonly scribe: KnowledgeScribeSettings
  readonly index?: KnowledgeIndex
  readonly recall?: KnowledgeRecallSettings
}

const DEFAULT_SCRIBE_RUNS_PER_DAY = 200
const DEFAULT_SCRIBE_CHARS_PER_DAY = 2_000_000
const DEFAULT_RECALL_ITEMS = 6
const DEFAULT_RECALL_CHARS = 1_500
const DEFAULT_RECALL_TIMEOUT_MS = 200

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
 * vault write or a commit that fails keeps the change and writes one line through `write`; a hand
 * edit of the vault that conflicts with the store writes one line naming the page and its copy.
 *
 * `LOOPCLAW_KNOWLEDGE_RECALL=on` also opens the search index beside the file
 * (`knowledge.index.sqlite`, never committed), which needs the optional dependency `better-sqlite3`:
 * without it the start is refused (`KnowledgeSearchUnavailableError`). The index gives the agents
 * `knowledge_search`, and the owner's direct chats automatic recall ({@link knowledgeRecallPlugins}).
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
        if (error instanceof Error && error.name === 'KnowledgeVaultConflictError') write(`loopclaw-knowledge: ${error.message}`)
        else write(`loopclaw-knowledge: vault write failed, the change is kept: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
    checkpoints: {
      history: checkpoints,
      onError: (error) => {
        write(`loopclaw-knowledge: checkpoint failed, the change is kept: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
  })
  const recall = readRecallSettings(env)
  if (recall === undefined) return { store, file, checkpoints, scribe }
  const index = createKnowledgeIndex({ store, file: join(dirname(file), KNOWLEDGE_INDEX_FILE) })
  return { store, file, checkpoints, scribe, index, recall }
}

function readRecallSettings(env: Readonly<Record<string, string | undefined>>): KnowledgeRecallSettings | undefined {
  const switched = env.LOOPCLAW_KNOWLEDGE_RECALL
  if (switched !== undefined && switched !== '' && switched !== 'on' && switched !== 'off') {
    throw new LoopClawConfigError(`LOOPCLAW_KNOWLEDGE_RECALL must be "on", "off" or unset, not "${switched}"`, { variable: 'LOOPCLAW_KNOWLEDGE_RECALL' })
  }
  if (switched !== 'on') return undefined
  return {
    maxItems: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_RECALL_ITEMS', DEFAULT_RECALL_ITEMS),
    maxChars: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_RECALL_CHARS', DEFAULT_RECALL_CHARS),
    timeoutMs: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_RECALL_TIMEOUT_MS', DEFAULT_RECALL_TIMEOUT_MS),
  }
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
 * The `knowledge_*` tools of an agent over the one store, or none with knowledge off; with recall on,
 * `knowledge_search` too. A record made in a turn is attributed to that turn's session
 * (`ctx.threadId`). `owner: true` lets the agent change what is recalled automatically
 * (`knowledge_recall_pin`); give it only to an agent that answers the owner alone.
 */
export function knowledgeTools(settings: KnowledgeSettings | undefined, options: { readonly owner?: boolean } = {}): CustomTool[] {
  if (settings === undefined) return []
  return createKnowledgeTools({
    store: settings.store,
    ...(settings.index === undefined ? {} : { index: settings.index }),
    ...(options.owner === true ? { canApprove: () => true } : {}),
  })
}

/**
 * The plugin that recalls from the store before each message of an owner's direct chat, or none
 * with recall off. Give it only to the owner's own conversation: a shared chat never gets recall.
 * Each turn that injected records, and each that failed or ran out of time, is one log line, never
 * the words.
 */
export function knowledgeRecallPlugins(settings: KnowledgeSettings | undefined, write: (line: string) => void): Plugin[] {
  if (settings?.index === undefined || settings.recall === undefined) return []
  return [
    createKnowledgeRecallPlugin({
      store: settings.store,
      index: settings.index,
      audience: 'owner',
      maxItems: settings.recall.maxItems,
      maxChars: settings.recall.maxChars,
      timeoutMs: settings.recall.timeoutMs,
      onDiagnostic: (diagnostic) => {
        const line = recallLine(diagnostic)
        if (line !== undefined) write(line)
      },
    }),
  ]
}

/** The log line of one turn's recall; none for a turn that had nothing to recall. */
export function recallLine(diagnostic: KnowledgeRecallDiagnostic): string | undefined {
  switch (diagnostic.outcome) {
    case 'injected':
      return `loopclaw-knowledge: recall injected ${diagnostic.injected.join(', ')}${diagnostic.pointers.length === 0 ? '' : `, pointed at ${diagnostic.pointers.join(', ')}`} (${String(diagnostic.chars)} chars, ${String(diagnostic.elapsedMs)} ms)`
    case 'skipped':
      return diagnostic.reason === 'audience' ? undefined : `loopclaw-knowledge: recall skipped: ${diagnostic.reason} (${String(diagnostic.elapsedMs)} ms)`
    case 'error':
      return `loopclaw-knowledge: recall failed, the turn goes on without it: ${diagnostic.error instanceof Error ? diagnostic.error.message : String(diagnostic.error)}`
    case 'none':
      return undefined
  }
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
