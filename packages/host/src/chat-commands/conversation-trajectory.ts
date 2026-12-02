import type { SessionMessage, SessionMessagePart } from 'loopzero-sdk'

import type { ConversationContext } from './conversation-context.js'
import { writeWorkspaceExport } from './workspace-export.js'

/** The `traceSchema` of every event this module writes. */
export const TRAJECTORY_SCHEMA = 'loopzero-trajectory'

/**
 * One line of a trajectory file. The field names, the event types and the shape of `data` follow
 * OpenClaw's trajectory events (`traceSchema`, `schemaVersion`, `traceId`, `source`, `type`, `ts`,
 * `seq`, `sessionId`, ...), so a reader written for those reads these; `traceSchema` names this
 * schema, not OpenClaw's.
 *
 * Event types: `context.compiled` (source `export`: the system prompt and the tools, when known),
 * then, from the transcript, `user.message`, `assistant.message`, `tool.call` (one per call an
 * assistant message made, linked to it by `assistantEntryId`) and `tool.result`.
 */
export interface TrajectoryEvent {
  readonly traceSchema: typeof TRAJECTORY_SCHEMA
  readonly schemaVersion: 1
  /** The session's id: one trace per session. */
  readonly traceId: string
  readonly source: 'transcript' | 'export'
  readonly type: string
  /**
   * When the export was made. A transcript message carries no time of its own, so every event of
   * one export has the same `ts`, and `seq` is their order.
   */
  readonly ts: string
  /** 1, 2, 3, ... in the order of the file. */
  readonly seq: number
  readonly sessionId: string
  readonly sessionKey?: string
  /** The model the session runs, as the app names it. */
  readonly modelId?: string
  /** The transcript message the event comes from: `message-<n>`, counted from 1. */
  readonly entryId?: string
  /** The message before it in the transcript; on a tool result, the assistant message that called. */
  readonly parentEntryId?: string | null
  readonly data: Record<string, unknown>
}

export interface ConversationTrajectoryOptions {
  readonly sessionId: string
  readonly sessionKey?: string
  readonly model?: string
  readonly exportedAt: Date
  /** The system prompt and tools; absent, the trajectory has no `context.compiled` event. */
  readonly context?: ConversationContext
  /**
   * Applied to every string the events carry (prompt, tool schemas, call arguments, results)
   * before it is written, such as masking the values no export may carry. Default: none.
   */
  readonly redact?: (text: string) => string
}

/** A content block as a trajectory carries it: text as it is, any other kind by its type alone. */
type TrajectoryBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'toolCall'
      readonly id: string
      readonly name: string
      readonly arguments: unknown
    }
  | { readonly type: string }

function resultBlocks(
  content: Extract<SessionMessagePart, { type: 'tool_result' }>['content'],
): TrajectoryBlock[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  // An image's bytes are left out: a trajectory is read for what happened, and they can be megabytes.
  return content.map((block) =>
    block.type === 'text' ? { type: 'text', text: block.text } : { type: block.type },
  )
}

/** Every string inside `value` run through `redact`; keys are kept as they are. */
function redactDeep(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redact))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, redact)]),
    )
  }
  return value
}

/**
 * A conversation as trajectory events ({@link TrajectoryEvent}), in order: the compiled context
 * when it is known, then each message, each tool call an assistant message made, and each tool
 * result, linked to its call by `toolCallId` and to the calling message by `parentEntryId`. A
 * message whose parts are not known is carried by its text. Every string goes through `redact`.
 */
export function conversationTrajectory(
  messages: readonly SessionMessage[],
  options: ConversationTrajectoryOptions,
): TrajectoryEvent[] {
  const redact = options.redact ?? ((text: string) => text)
  const ts = options.exportedAt.toISOString()
  const events: TrajectoryEvent[] = []
  const push = (
    source: TrajectoryEvent['source'],
    type: string,
    data: Record<string, unknown>,
    entry?: { readonly entryId: string; readonly parentEntryId: string | null },
  ): void => {
    events.push({
      traceSchema: TRAJECTORY_SCHEMA,
      schemaVersion: 1,
      traceId: options.sessionId,
      source,
      type,
      ts,
      seq: events.length + 1,
      sessionId: options.sessionId,
      ...(options.sessionKey === undefined ? {} : { sessionKey: options.sessionKey }),
      ...(options.model === undefined ? {} : { modelId: options.model }),
      ...entry,
      data: redactDeep(data, redact) as Record<string, unknown>,
    })
  }

  const { context } = options
  if (context !== undefined) {
    push('export', 'context.compiled', {
      ...(context.systemPrompt === undefined ? {} : { systemPrompt: context.systemPrompt }),
      tools: context.tools.map((tool) => ({ ...tool })),
      ...(context.unlistedToolSources === undefined
        ? {}
        : { unlistedToolSources: [...context.unlistedToolSources] }),
    })
  }

  // Which assistant message made each call, and under which tool name, for the results that follow.
  const calls = new Map<string, { readonly entryId: string; readonly name: string }>()
  let previous: string | null = null
  messages.forEach((message, index) => {
    const entryId = `message-${String(index + 1)}`
    const parts: readonly SessionMessagePart[] = message.parts ?? [
      { type: 'text', text: message.text },
    ]
    if (message.role === 'assistant') {
      const content: TrajectoryBlock[] = parts.map((part) => {
        switch (part.type) {
          case 'text':
            return { type: 'text', text: part.text }
          case 'tool_use':
            return { type: 'toolCall', id: part.id, name: part.name, arguments: part.input }
          case 'tool_result':
            return { type: 'toolResult', toolCallId: part.toolUseId }
        }
      })
      push(
        'transcript',
        'assistant.message',
        { message: { role: 'assistant', content } },
        { entryId, parentEntryId: previous },
      )
      parts.forEach((part, blockIndex) => {
        if (part.type !== 'tool_use') return
        calls.set(part.id, { entryId, name: part.name })
        push(
          'transcript',
          'tool.call',
          {
            toolCallId: part.id,
            name: part.name,
            arguments: part.input,
            assistantEntryId: entryId,
            blockIndex,
          },
          { entryId, parentEntryId: previous },
        )
      })
    } else {
      const written = parts.filter((part) => part.type !== 'tool_result')
      if (written.length > 0) {
        const content = written.map((part) =>
          part.type === 'text' ? { type: 'text', text: part.text } : { type: part.type },
        )
        push(
          'transcript',
          'user.message',
          { message: { role: 'user', content } },
          { entryId, parentEntryId: previous },
        )
      }
      for (const part of parts) {
        if (part.type !== 'tool_result') continue
        const call = calls.get(part.toolUseId)
        push(
          'transcript',
          'tool.result',
          {
            message: {
              role: 'toolResult',
              toolCallId: part.toolUseId,
              ...(call === undefined ? {} : { toolName: call.name }),
              content: resultBlocks(part.content),
              isError: part.isError === true,
            },
          },
          { entryId, parentEntryId: call?.entryId ?? previous },
        )
      }
    }
    previous = entryId
  })
  return events
}

/** Events as JSON Lines: one object per line, each line ending in a newline. */
export function trajectoryJsonl(events: readonly TrajectoryEvent[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join('')
}

export interface ExportTrajectoryOptions extends Omit<ConversationTrajectoryOptions, 'exportedAt'> {
  /** The folder the export is written in; a given path must stay inside it. */
  readonly workspace: string
  readonly messages: readonly SessionMessage[]
  /**
   * Where to write, relative to the workspace or absolute inside it; must end in `.jsonl`. A file
   * already there is replaced. Absent: a new file in the workspace named for the export's time.
   */
  readonly path?: string
  /** The start of a generated file name. Default: `trajectory`. */
  readonly filePrefix?: string
  /** Folders of the workspace (relative) no export may be written in, such as an app's state. */
  readonly protectedDirs?: readonly string[]
  /** Default: now. */
  readonly exportedAt?: Date
}

/** Where a trajectory was written, and what it holds. */
export interface ExportedTrajectory {
  /** The absolute path of the file. */
  readonly file: string
  /** The path of the file relative to the workspace. */
  readonly relativePath: string
  readonly messages: number
  /** How many lines the file has. */
  readonly events: number
}

/**
 * Write a conversation's trajectory ({@link conversationTrajectory}) as a JSON Lines file inside
 * `workspace`, the way an assistant's `/export-trajectory` hands it over. Paths follow the rules
 * of `exportConversationHtml` with `.jsonl` in place of `.html`: a generated name never replaces
 * an earlier export, and a given path must stay inside the workspace and out of `protectedDirs`.
 * Every refusal is a `ConversationExportError`. The file is written mode 0600.
 */
export async function exportConversationTrajectory(
  options: ExportTrajectoryOptions,
): Promise<ExportedTrajectory> {
  const exportedAt = options.exportedAt ?? new Date()
  const events = conversationTrajectory(options.messages, { ...options, exportedAt })
  const written = await writeWorkspaceExport({
    workspace: options.workspace,
    content: trajectoryJsonl(events),
    format: 'jsonl',
    filePrefix: options.filePrefix ?? 'trajectory',
    exportedAt,
    ...(options.path === undefined ? {} : { path: options.path }),
    ...(options.protectedDirs === undefined ? {} : { protectedDirs: options.protectedDirs }),
  })
  return { ...written, messages: options.messages.length, events: events.length }
}
