import type { SessionMessagePart } from 'loopzero-sdk'

import type { ConversationContext } from './conversation-context.js'
import type { ConversationMessage } from './transcript-times.js'
import { type WorkspaceExportEntry, writeWorkspaceFolder } from './workspace-export.js'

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
   * When it happened: for a transcript event, the time its message's record was written
   * (`ConversationMessage.timestamp`); for `context.compiled`, the time of the export. Absent on an
   * event whose message has no known time, which then carries `timestampMissing: true` rather than
   * the time of the export. `seq` is the order either way.
   */
  readonly ts?: string
  /** Present, and `true`, on a transcript event whose message has no known time. */
  readonly timestampMissing?: true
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
  messages: readonly ConversationMessage[],
  options: ConversationTrajectoryOptions,
): TrajectoryEvent[] {
  const redact = options.redact ?? ((text: string) => text)
  const exportTime = options.exportedAt.toISOString()
  const events: TrajectoryEvent[] = []
  // The time of the message being turned into events; `undefined` while it has none.
  let messageTime: string | undefined
  const push = (
    source: TrajectoryEvent['source'],
    type: string,
    data: Record<string, unknown>,
    entry?: { readonly entryId: string; readonly parentEntryId: string | null },
  ): void => {
    const ts = source === 'export' ? exportTime : messageTime
    events.push({
      traceSchema: TRAJECTORY_SCHEMA,
      schemaVersion: 1,
      traceId: options.sessionId,
      source,
      type,
      ...(ts === undefined ? { timestampMissing: true as const } : { ts }),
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
    messageTime = message.timestamp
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
  /** The folder the export is written in; its own folder is made inside it. */
  readonly workspace: string
  /** What `readConversation` returned: a message's `timestamp` becomes its events' `ts`. */
  readonly messages: readonly ConversationMessage[]
  /**
   * The export's folder, relative to the workspace; it must not exist yet. Absent: a new folder
   * `<exportsDir>/<folderPrefix>-<session>-<time>`.
   */
  readonly folder?: string
  /** Where a generated folder goes, relative to the workspace. Default: `trajectory-exports`. */
  readonly exportsDir?: string
  /** The start of a generated folder name. Default: `trajectory`. */
  readonly folderPrefix?: string
  /** The session's transcript file, named in the manifest's `sourceFiles`. */
  readonly transcriptFile?: string
  /** Folders of the workspace (relative) no export may be written in, such as an app's state. */
  readonly protectedDirs?: readonly string[]
  /** Default: now. */
  readonly exportedAt?: Date
}

/** A file of the bundle as the manifest lists it. */
export interface TrajectoryBundleFile {
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
}

/** Something the reader of a bundle should know about its events, as OpenClaw's manifest warns. */
export interface TrajectoryWarning {
  readonly source: 'transcript'
  readonly code: 'missing_timestamp'
  readonly count: number
  /** The messages concerned, counted from 1 as their `entryId` is. */
  readonly rows: readonly number[]
  readonly message: string
}

/**
 * `manifest.json` of a trajectory bundle. Its fields follow OpenClaw's trajectory manifest, so a
 * reader of those reads this one; `traceSchema` names this schema.
 */
export interface TrajectoryManifest {
  readonly traceSchema: typeof TRAJECTORY_SCHEMA
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly traceId: string
  readonly sessionId: string
  readonly sessionKey?: string
  readonly workspaceDir: string
  /** The last message of the conversation's branch, `null` for none. */
  readonly leafId: string | null
  readonly eventCount: number
  /** Always 0: the events come from the transcript and the export, none from a runtime trace. */
  readonly runtimeEventCount: 0
  readonly transcriptEventCount: number
  readonly sourceFiles: { readonly session?: string }
  /** The capture files the bundle holds, as OpenClaw lists them: `metadata.json`, then `artifacts.json` and `prompts.json` when written. */
  readonly supplementalFiles: readonly string[]
  /** Every other file of the bundle, in the order it was written. */
  readonly contents: readonly TrajectoryBundleFile[]
  readonly warnings?: readonly TrajectoryWarning[]
}

/** Where a trajectory bundle was written, and what it holds. */
export interface ExportedTrajectory {
  /** The absolute path of the bundle's folder. */
  readonly folder: string
  /** The path of the folder relative to the workspace. */
  readonly relativePath: string
  readonly messages: number
  /** How many events `events.jsonl` holds. */
  readonly events: number
  /** How many messages carry no known time. */
  readonly untimedMessages: number
  readonly manifest: TrajectoryManifest
}

/** The longest tool error `artifacts.json` keeps, in characters. */
const MAX_TOOL_ERROR_CHARS = 2_000

/** The text a user message was written with, or `undefined` for one that only carries tool results. */
function promptOf(message: ConversationMessage): string | undefined {
  if (message.role !== 'user') return undefined
  if (message.parts === undefined) return message.text
  const texts = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []))
  return texts.length === 0 ? undefined : texts.join('\n')
}

/** The text of a tool result, as `lastToolError` carries it. */
function resultText(
  content: Extract<SessionMessagePart, { type: 'tool_result' }>['content'],
): string {
  const text =
    typeof content === 'string'
      ? content
      : content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  return text.slice(0, MAX_TOOL_ERROR_CHARS)
}

/**
 * The fields of OpenClaw's `artifacts.json` that the transcript can tell, for the last turn (from
 * the last prompt on): `assistantTexts`, `finalPromptText`, `toolMetas` and `lastToolError`.
 * OpenClaw fills the others (`finalStatus`, `usage`, `stopReason`, timeouts) from its runtime
 * trace, which a transcript does not hold, so they are left out rather than guessed. `undefined`
 * while no turn has answered.
 */
function lastTurnArtifacts(
  messages: readonly ConversationMessage[],
): Record<string, unknown> | undefined {
  const last = lastPrompt(messages)
  const turn = messages.slice(last?.index ?? 0)
  if (!turn.some((message) => message.role === 'assistant')) return undefined
  const assistantTexts = turn
    .flatMap((message) => (message.role === 'assistant' ? textsOf(message) : []))
    .filter((text) => text.trim() !== '')
  const { toolMetas, lastToolError } = toolOutcomes(turn)
  return {
    assistantTexts,
    ...(last === undefined ? {} : { finalPromptText: last.prompt }),
    ...(toolMetas.length === 0 ? {} : { toolMetas }),
    ...(lastToolError === undefined ? {} : { lastToolError }),
  }
}

/** The last message that carries a prompt, with its index, or `undefined` for none. */
function lastPrompt(
  messages: readonly ConversationMessage[],
): { index: number; prompt: string } | undefined {
  for (const [index, message] of [...messages.entries()].reverse()) {
    const prompt = promptOf(message)
    if (prompt !== undefined) return { index, prompt }
  }
  return undefined
}

/** The text parts of a message, or its text when it has no parts. */
function textsOf(message: ConversationMessage): string[] {
  return message.parts === undefined
    ? [message.text]
    : message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []))
}

/** The tool calls of a turn, each marked with whether its result was an error, and the last error. */
function toolOutcomes(turn: readonly ConversationMessage[]): {
  toolMetas: { toolName: string; toolCallId: string; isError?: boolean }[]
  lastToolError: { toolName: string; error: string } | undefined
} {
  const toolMetas: { toolName: string; toolCallId: string; isError?: boolean }[] = []
  let lastToolError: { toolName: string; error: string } | undefined
  for (const part of turn.flatMap((message) => message.parts ?? [])) {
    if (part.type === 'tool_use') toolMetas.push({ toolName: part.name, toolCallId: part.id })
    if (part.type !== 'tool_result') continue
    const meta = toolMetas.find((held) => held.toolCallId === part.toolUseId)
    if (meta !== undefined) meta.isError = part.isError === true
    if (part.isError === true)
      lastToolError = { toolName: meta?.toolName ?? 'unknown', error: resultText(part.content) }
  }
  return { toolMetas, lastToolError }
}

/**
 * `artifacts.json` and `prompts.json`, each opened with OpenClaw's capture header, for the ones the
 * conversation has something to say in.
 */
function captureFiles(
  options: ExportTrajectoryOptions,
  exportedAt: Date,
  redact: (text: string) => string,
): WorkspaceExportEntry[] {
  const header = {
    traceSchema: TRAJECTORY_SCHEMA,
    schemaVersion: 1,
    generatedAt: exportedAt.toISOString(),
    traceId: options.sessionId,
    sessionId: options.sessionId,
    ...(options.sessionKey === undefined ? {} : { sessionKey: options.sessionKey }),
  }
  const captures: [string, Record<string, unknown> | undefined][] = [
    ['artifacts.json', lastTurnArtifacts(options.messages)],
    ['prompts.json', promptsCapture(options.messages, options.context?.systemPrompt)],
  ]
  return captures.flatMap(([name, capture]) =>
    capture === undefined
      ? []
      : [{ name, content: json(redactDeep({ ...header, ...capture }, redact)) }],
  )
}

/**
 * OpenClaw's `prompts.json`: the system prompt and every prompt submitted, the latest apart.
 * `undefined` with neither. OpenClaw's `skillsPrompt`, `userPromptPrefixText` and
 * `systemPromptReport` come from its runtime metadata and are left out.
 */
function promptsCapture(
  messages: readonly ConversationMessage[],
  systemPrompt: string | undefined,
): Record<string, unknown> | undefined {
  const submittedPrompts = messages.flatMap((message) => {
    const prompt = promptOf(message)
    return prompt === undefined ? [] : [prompt]
  })
  if (systemPrompt === undefined && submittedPrompts.length === 0) return undefined
  return {
    ...(systemPrompt === undefined ? {} : { system: systemPrompt }),
    submittedPrompts,
    ...(submittedPrompts.length === 0 ? {} : { latestSubmittedPrompt: submittedPrompts.at(-1) }),
  }
}

/** Where a generated bundle folder goes, by default. */
const DEFAULT_EXPORTS_DIR = 'trajectory-exports'

/** The media type of a bundle file, by its extension. */
function mediaTypeOf(name: string): string {
  if (name.endsWith('.txt')) return 'text/plain'
  if (name.endsWith('.jsonl')) return 'application/x-ndjson'
  return 'application/json'
}

/** A session id as a piece of a folder name. */
const folderSafe = (text: string): string => text.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 64)

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/**
 * Write a conversation's trajectory as a folder in the workspace, the bundle OpenClaw's
 * `/export-trajectory` writes: `manifest.json` ({@link TrajectoryManifest}), `events.jsonl` (the
 * events of {@link conversationTrajectory}), `session-branch.json` (the messages the events came
 * from, with their times), `metadata.json`, `artifacts.json` (the last turn's answers, prompt and
 * tool calls, once a turn has answered), `prompts.json` (the system prompt and the prompts
 * submitted), and, when the context is known, `system-prompt.txt` and `tools.json`. A message with no known time gets no `ts` in its events, and the manifest warns
 * which ones (`missing_timestamp`). Every string passes through `redact`. The folder is new every
 * time ({@link writeWorkspaceFolder}); every refusal is a `ConversationExportError`.
 */
export async function exportConversationTrajectory(
  options: ExportTrajectoryOptions,
): Promise<ExportedTrajectory> {
  const exportedAt = options.exportedAt ?? new Date()
  const redact = options.redact ?? ((text: string) => text)
  const events = conversationTrajectory(options.messages, { ...options, exportedAt })
  const { context } = options
  const untimed = options.messages.flatMap((message, index) =>
    message.timestamp === undefined ? [index + 1] : [],
  )
  const branch = options.messages.map((message, index) => ({
    entryId: `message-${String(index + 1)}`,
    parentEntryId: index === 0 ? null : `message-${String(index)}`,
    role: message.role,
    ...(message.timestamp === undefined
      ? { timestampMissing: true }
      : { timestamp: message.timestamp }),
    text: message.text,
    ...(message.parts === undefined ? {} : { parts: message.parts }),
  }))
  const captures = captureFiles(options, exportedAt, redact)
  const files: WorkspaceExportEntry[] = [
    { name: 'events.jsonl', content: trajectoryJsonl(events) },
    { name: 'session-branch.json', content: json(redactDeep(branch, redact)) },
    {
      name: 'metadata.json',
      content: json(
        redactDeep(
          {
            sessionId: options.sessionId,
            ...(options.sessionKey === undefined ? {} : { sessionKey: options.sessionKey }),
            ...(options.model === undefined ? {} : { modelId: options.model }),
            exportedAt: exportedAt.toISOString(),
            messageCount: options.messages.length,
          },
          redact,
        ),
      ),
    },
    ...captures,
    ...(context?.systemPrompt === undefined
      ? []
      : [{ name: 'system-prompt.txt', content: redact(context.systemPrompt) }]),
    ...(context === undefined
      ? []
      : [{ name: 'tools.json', content: json(redactDeep(context.tools, redact)) }]),
  ]
  const contents: TrajectoryBundleFile[] = files.map((file) => ({
    path: file.name,
    mediaType: mediaTypeOf(file.name),
    bytes: Buffer.byteLength(file.content, 'utf8'),
  }))
  const transcriptEvents = events.filter((event) => event.source === 'transcript').length
  const manifest: TrajectoryManifest = {
    traceSchema: TRAJECTORY_SCHEMA,
    schemaVersion: 1,
    generatedAt: exportedAt.toISOString(),
    traceId: options.sessionId,
    sessionId: options.sessionId,
    ...(options.sessionKey === undefined ? {} : { sessionKey: options.sessionKey }),
    workspaceDir: options.workspace,
    leafId: options.messages.length === 0 ? null : `message-${String(options.messages.length)}`,
    eventCount: events.length,
    runtimeEventCount: 0,
    transcriptEventCount: transcriptEvents,
    sourceFiles: options.transcriptFile === undefined ? {} : { session: options.transcriptFile },
    supplementalFiles: ['metadata.json', ...captures.map((capture) => capture.name)],
    contents,
    ...(untimed.length === 0
      ? {}
      : {
          warnings: [
            {
              source: 'transcript',
              code: 'missing_timestamp',
              count: untimed.length,
              rows: untimed,
              message:
                'These messages carry no time in the transcript, so their events have no ts; the export time was not put in its place.',
            },
          ],
        }),
  }
  const written = await writeWorkspaceFolder({
    workspace: options.workspace,
    files: [{ name: 'manifest.json', content: json(manifest) }, ...files],
    parent: options.exportsDir ?? DEFAULT_EXPORTS_DIR,
    name: `${options.folderPrefix ?? 'trajectory'}-${folderSafe(options.sessionId)}`,
    exportedAt,
    ...(options.folder === undefined ? {} : { folder: options.folder }),
    ...(options.protectedDirs === undefined ? {} : { protectedDirs: options.protectedDirs }),
  })
  return {
    ...written,
    messages: options.messages.length,
    events: events.length,
    untimedMessages: untimed.length,
    manifest,
  }
}
