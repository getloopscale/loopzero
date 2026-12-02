import type { Writable } from 'node:stream'

import type { KnowledgeEntity, KnowledgeStore, KnowledgeTimelineEntry } from 'loopzero-agents/tools'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { resolveInstance } from '../instance.js'
import { readKnowledgeSettings } from './knowledge-settings.js'

export interface WorkspaceCommandIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  readonly stderr: Writable
}

const USAGE_TEXT = 'loopclaw knowledge: expected timeline <entity> | checkpoints [--limit <n>] | restore <commit>'

/**
 * The workspace a running instance keeps `.loopclaw/` in, read the way `start` and `sessions` read
 * it: the configuration file, then the profile. Without one the command is refused, naming the variable.
 */
export function commandWorkspace(io: WorkspaceCommandIo): string {
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const workspace = env.LOOPCLAW_WORKSPACE?.trim() || resolveInstance(env, { homeDir: io.homeDir }).workspace
  if (workspace === undefined || workspace === '') {
    throw new LoopClawConfigError('LOOPCLAW_WORKSPACE must be set to the directory LoopClaw keeps its knowledge in', { variable: 'LOOPCLAW_WORKSPACE' })
  }
  return workspace
}

/** One entity by id, or by a name or alias that names exactly one. */
function entityOf(store: KnowledgeStore, query: string): KnowledgeEntity {
  const byId = store.entities().find((entity) => entity.id === query)
  if (byId !== undefined) return byId
  const found = store.findEntities(query)
  if (found.length === 0) throw new UsageError(`loopclaw knowledge: no entity is named "${query}"`)
  if (found.length > 1) {
    throw new UsageError(`loopclaw knowledge: "${query}" names ${String(found.length)} entities (${found.map((e) => `${e.name} ${e.id}`).join(', ')}); give the id`)
  }
  return found[0] as KnowledgeEntity
}

/** One line of a timeline: when, what happened, and the words. */
export function timelineLine(entry: KnowledgeTimelineEntry): string {
  const at = new Date(entry.at).toISOString()
  switch (entry.type) {
    case 'entity_created':
      return `${at}  created     ${entry.entity.kind} ${entry.entity.name}`
    case 'fact_recorded':
      return `${at}  fact        ${entry.fact.id}  ${entry.fact.statement}${entry.fact.supersededBy === undefined ? '' : ' (replaced)'}${entry.fact.withdrawnAt === undefined ? '' : ' (withdrawn)'}`
    case 'fact_superseded':
      return `${at}  replaced    ${entry.fact.id}  by ${entry.supersededBy.id}: ${entry.supersededBy.statement}`
    case 'commitment_recorded': {
      const due = entry.commitment.dueDate === undefined ? '' : ` (due ${entry.commitment.dueDate})`
      return `${at}  commitment  ${entry.commitment.id}  ${entry.commitment.direction}: ${entry.commitment.description}${due}`
    }
    case 'commitment_completed': {
      const note = entry.commitment.completionNote === undefined ? '' : `: ${entry.commitment.completionNote}`
      return `${at}  completed   ${entry.commitment.id}${note}`
    }
    case 'fact_withdrawn':
      return `${at}  withdrawn   ${entry.fact.id}${entry.fact.withdrawReason === undefined ? '' : `: ${entry.fact.withdrawReason}`}`
    case 'relationship_recorded':
      return `${at}  connection  ${entry.relationship.id}  ${entry.relationship.fromId} ${entry.relationship.label} ${entry.relationship.toId}`
    case 'relationship_withdrawn':
      return `${at}  withdrawn   ${entry.relationship.id}${entry.relationship.withdrawReason === undefined ? '' : `: ${entry.relationship.withdrawReason}`}`
    case 'entity_merged':
      return `${at}  merged      ${entry.absorbed.id} ${entry.absorbed.name}${entry.absorbed.mergeReason === undefined ? '' : `: ${entry.absorbed.mergeReason}`}`
  }
}

/**
 * `loopclaw knowledge timeline|checkpoints|restore` (OC-121): read an entity's history from the
 * knowledge file in time order, list the file's Git checkpoints, or put the file back as it was at
 * one. A restore is itself a checkpoint, so it can be undone; a running instance reads the restored
 * file on its next request.
 */
export async function knowledgeCommand(args: readonly string[], io: WorkspaceCommandIo): Promise<number> {
  const [verb, ...rest] = args
  const workspace = commandWorkspace(io)
  const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace, (line) => io.stderr.write(`${line}\n`))
  if (settings === undefined) throw new UsageError(USAGE_TEXT)
  if (verb === 'timeline') {
    const query = rest.join(' ').trim()
    if (query === '') throw new UsageError(USAGE_TEXT)
    const entity = entityOf(settings.store, query)
    io.stdout.write(`${entity.name} (${entity.id})\n`)
    for (const entry of settings.store.timeline(entity.id).entries) io.stdout.write(`${timelineLine(entry)}\n`)
    return 0
  }
  if (verb === 'checkpoints') {
    const limit = rest.length === 0 ? 50 : rest.length === 2 && rest[0] === '--limit' && /^\d+$/.test(rest[1] ?? '') ? Number(rest[1]) : Number.NaN
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError(USAGE_TEXT)
    const listed = await settings.checkpoints.list(limit)
    for (const checkpoint of listed) io.stdout.write(`${checkpoint.commit.slice(0, 12)}  ${new Date(checkpoint.at).toISOString()}  ${checkpoint.message}\n`)
    if (listed.length === 0) io.stdout.write('no checkpoints\n')
    return 0
  }
  if (verb === 'restore') {
    if (rest.length !== 1) throw new UsageError(USAGE_TEXT)
    const restored = await settings.store.restore(rest[0] as string)
    io.stdout.write(restored === undefined ? `the knowledge file already is as it was at ${rest[0] as string}\n` : `restored ${rest[0] as string} as checkpoint ${restored.commit.slice(0, 12)}\n`)
    return 0
  }
  throw new UsageError(USAGE_TEXT)
}
