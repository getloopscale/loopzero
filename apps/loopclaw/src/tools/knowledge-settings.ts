import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import {
  createKnowledgeCheckpoints,
  createKnowledgeExtractor,
  createKnowledgeStore,
  createKnowledgeTools,
  type KnowledgeCheckpoints,
  type KnowledgeExtractionResult,
  type KnowledgeExtractor,
  type KnowledgeStore,
} from 'loopzero-agents/tools'

import type { TurnAgent, TurnMessage, TurnRun } from '../agent-port.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import type { GenerateObject } from '../workflows/triage-workflow.js'

/** The knowledge store `LOOPCLAW_KNOWLEDGE=on` opened at start, its file and the file's checkpoints. */
export interface KnowledgeSettings {
  readonly store: KnowledgeStore
  readonly file: string
  readonly checkpoints: KnowledgeCheckpoints
}

/**
 * `<workspace>/.loopclaw/knowledge/knowledge.json`. The file has a directory of its own because the
 * checkpoints are a Git repository there (`.loopclaw/knowledge/.git`), which holds that file only
 * and is never the workspace's own repository.
 */
export function knowledgeFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'knowledge', 'knowledge.json')
}

/**
 * `LOOPCLAW_KNOWLEDGE`: unset or empty is off; `on` opens the knowledge store at start, so a file
 * that cannot be read as knowledge refuses the start (`KnowledgeStoreError`, naming the file)
 * before anything is installed, as the schedule's file does. Any other value is refused. Every
 * change is committed as a checkpoint when `git` is on `PATH`; a commit that fails keeps the
 * change and writes one line through `write`.
 */
export function readKnowledgeSettings(
  env: Readonly<Record<string, string | undefined>>,
  workspace: string,
  write: (line: string) => void = () => undefined,
): KnowledgeSettings | undefined {
  const value = env.LOOPCLAW_KNOWLEDGE
  if (value === undefined || value === '') return undefined
  if (value !== 'on') throw new LoopClawConfigError(`LOOPCLAW_KNOWLEDGE must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_KNOWLEDGE' })
  const file = knowledgeFile(workspace)
  const checkpoints = createKnowledgeCheckpoints(file)
  const store = createKnowledgeStore(file, {
    checkpoints: {
      history: checkpoints,
      onError: (error) => {
        write(`loopclaw-knowledge: checkpoint failed, the change is kept: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
  })
  return { store, file, checkpoints }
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
 * With knowledge on and a JSON-only model call, the wrapper that sends every finished turn of an
 * owner's conversation to the extractor (OpenClaw's "learn from conversations" scribe, after each
 * turn rather than on a schedule). The extraction runs after the reply, never delays it, and a
 * failure is one log line: the turn itself already succeeded.
 */
export function knowledgeTurns(
  settings: KnowledgeSettings | undefined,
  generate: GenerateObject | undefined,
  write: (line: string) => void,
): KnowledgeTurns | undefined {
  if (settings === undefined || generate === undefined) return undefined
  const extractor = createKnowledgeExtractor({ store: settings.store, generate })
  return (agent, conversationId) => extractAfterTurns(agent, conversationId, extractor, write)
}

/** `agent`, whose finished turns (not steering sends) are extracted once each, in the background. */
export function extractAfterTurns<A extends TurnAgent>(agent: A, conversationId: string, extractor: KnowledgeExtractor, write: (line: string) => void): A {
  const extract = (user: string, assistant: string): void => {
    extractor
      .extract({ conversationId, messages: [{ role: 'user', text: user }, { role: 'assistant', text: assistant }] })
      .then(
        (result) => {
          if (result.facts.length + result.commitments.length + result.skipped.length > 0) write(extractionLine(conversationId, result))
        },
        (error: unknown) => {
          write(`loopclaw-knowledge: ${conversationId}: extraction failed: ${error instanceof Error ? error.message : String(error)}`)
        },
      )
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
