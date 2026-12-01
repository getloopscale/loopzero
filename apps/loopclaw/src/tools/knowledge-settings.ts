import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { createKnowledgeStore, createKnowledgeTools, type KnowledgeStore } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'

/** The knowledge store `LOOPCLAW_KNOWLEDGE=on` opened at start, and the file it keeps. */
export interface KnowledgeSettings {
  readonly store: KnowledgeStore
  readonly file: string
}

/** `<workspace>/.loopclaw/knowledge.json`, beside the schedule's file. */
export function knowledgeFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'knowledge.json')
}

/**
 * `LOOPCLAW_KNOWLEDGE`: unset or empty is off; `on` opens the knowledge store at start, so a file
 * that cannot be read as knowledge refuses the start (`KnowledgeStoreError`, naming the file)
 * before anything is installed, as the schedule's file does. Any other value is refused.
 */
export function readKnowledgeSettings(env: Readonly<Record<string, string | undefined>>, workspace: string): KnowledgeSettings | undefined {
  const value = env.LOOPCLAW_KNOWLEDGE
  if (value === undefined || value === '') return undefined
  if (value !== 'on') throw new LoopClawConfigError(`LOOPCLAW_KNOWLEDGE must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_KNOWLEDGE' })
  const file = knowledgeFile(workspace)
  return { store: createKnowledgeStore(file), file }
}

/**
 * The five `knowledge_*` tools of a `/control` agent over the one store, or none with knowledge off.
 * A record made in a turn is attributed to that turn's session (`ctx.threadId`).
 */
export function knowledgeTools(settings: KnowledgeSettings | undefined): CustomTool[] {
  return settings === undefined ? [] : createKnowledgeTools({ store: settings.store })
}
