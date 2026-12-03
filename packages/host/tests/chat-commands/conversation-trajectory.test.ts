import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  type ConversationContext,
  ConversationExportError,
  type ConversationMessage,
  conversationTrajectory,
  exportConversationTrajectory,
  TRAJECTORY_SCHEMA,
  type TrajectoryEvent,
  type TrajectoryManifest,
  trajectoryJsonl,
} from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspaceDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'host-trajectory-')))
  roots.push(root)
  return root
}

const EXPORTED_AT = new Date('2026-12-02T10:00:00.000Z')

/** A turn with one tool call, as `readConversation` returns it. */
const TURN: ConversationMessage[] = [
  { role: 'user', text: 'What is the tide today?' },
  {
    role: 'assistant',
    text: '[tool call] tide_table',
    parts: [
      { type: 'text', text: 'Let me look.' },
      { type: 'tool_use', id: 'call-1', name: 'tide_table', input: { port: 'Santos' } },
    ],
  },
  {
    role: 'user',
    text: '[tool result] high tide 06:10',
    parts: [{ type: 'tool_result', toolUseId: 'call-1', content: 'high tide 06:10' }],
  },
  { role: 'assistant', text: 'High tide is at 06:10.' },
]

const CONTEXT: ConversationContext = {
  systemPrompt: 'You are a tide assistant.',
  tools: [
    { name: 'tide_table', description: 'Tide times of a port.', parameters: { type: 'object' } },
  ],
}

const typesOf = (events: readonly TrajectoryEvent[]): string[] => events.map((event) => event.type)

describe('conversationTrajectory', () => {
  it('opens with the compiled context, then one event per message and per tool call, in order', () => {
    const events = conversationTrajectory(TURN, {
      sessionId: 'session-1',
      exportedAt: EXPORTED_AT,
      context: CONTEXT,
    })

    expect(typesOf(events)).toEqual([
      'context.compiled',
      'user.message',
      'assistant.message',
      'tool.call',
      'tool.result',
      'assistant.message',
    ])
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('stamps every event with the schema and the session', () => {
    const events = conversationTrajectory(TURN, {
      sessionId: 'session-1',
      sessionKey: 'telegram:42',
      exportedAt: EXPORTED_AT,
      model: 'openrouter/google/gemini-2.5-flash-lite',
    })

    for (const event of events) {
      expect(event).toMatchObject({
        traceSchema: TRAJECTORY_SCHEMA,
        schemaVersion: 1,
        traceId: 'session-1',
        sessionId: 'session-1',
        sessionKey: 'telegram:42',
        modelId: 'openrouter/google/gemini-2.5-flash-lite',
      })
    }
  })

  it('gives each transcript event the time of its message, and the compiled context the export time', () => {
    const timed = TURN.map((message, index) => ({
      ...message,
      timestamp: `2026-12-01T09:0${String(index)}:00.000Z`,
    }))

    const events = conversationTrajectory(timed, {
      sessionId: 's',
      exportedAt: EXPORTED_AT,
      context: CONTEXT,
    })

    expect(events.map((event) => [event.type, event.ts])).toEqual([
      ['context.compiled', '2026-12-02T10:00:00.000Z'],
      ['user.message', '2026-12-01T09:00:00.000Z'],
      ['assistant.message', '2026-12-01T09:01:00.000Z'],
      ['tool.call', '2026-12-01T09:01:00.000Z'],
      ['tool.result', '2026-12-01T09:02:00.000Z'],
      ['assistant.message', '2026-12-01T09:03:00.000Z'],
    ])
    expect(events.some((event) => 'timestampMissing' in event)).toBe(false)
  })

  it('marks the events of a message with no known time instead of giving them the export time', () => {
    const mixed: ConversationMessage[] = [
      { role: 'user', text: 'old question' },
      { role: 'assistant', text: 'old answer' },
      { role: 'user', text: 'new question', timestamp: '2026-12-02T09:59:00.000Z' },
    ]

    const events = conversationTrajectory(mixed, { sessionId: 's', exportedAt: EXPORTED_AT })

    expect(events.map((event) => [event.ts, event.timestampMissing])).toEqual([
      [undefined, true],
      [undefined, true],
      ['2026-12-02T09:59:00.000Z', undefined],
    ])
  })

  it('carries the system prompt and the tool list in the compiled context', () => {
    const [compiled] = conversationTrajectory(TURN, {
      sessionId: 's',
      exportedAt: EXPORTED_AT,
      context: CONTEXT,
    })

    expect(compiled).toMatchObject({
      source: 'export',
      type: 'context.compiled',
      data: {
        systemPrompt: 'You are a tide assistant.',
        tools: [
          {
            name: 'tide_table',
            description: 'Tide times of a port.',
            parameters: { type: 'object' },
          },
        ],
      },
    })
  })

  it('links a tool call to the assistant message that made it and its result to the call', () => {
    const events = conversationTrajectory(TURN, { sessionId: 's', exportedAt: EXPORTED_AT })
    const assistant = events.find((event) => event.type === 'assistant.message')!
    const call = events.find((event) => event.type === 'tool.call')!
    const result = events.find((event) => event.type === 'tool.result')!

    expect(call.data).toEqual({
      toolCallId: 'call-1',
      name: 'tide_table',
      arguments: { port: 'Santos' },
      assistantEntryId: assistant.entryId,
      blockIndex: 1,
    })
    expect(result.data).toEqual({
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'tide_table',
        content: [{ type: 'text', text: 'high tide 06:10' }],
        isError: false,
      },
    })
    expect(result.parentEntryId).toBe(assistant.entryId)
  })

  it('emits no compiled context when none is known', () => {
    const events = conversationTrajectory(TURN, { sessionId: 's', exportedAt: EXPORTED_AT })

    expect(typesOf(events)).not.toContain('context.compiled')
  })

  it('masks a secret wherever it sits: system prompt, tool parameters, call arguments and results', () => {
    const secret = 'sk-live-0123456789'
    const events = conversationTrajectory(
      [
        {
          role: 'assistant',
          text: '',
          parts: [{ type: 'tool_use', id: 'c', name: 'api', input: { token: secret } }],
        },
        {
          role: 'user',
          text: '',
          parts: [
            {
              type: 'tool_result',
              toolUseId: 'c',
              content: [{ type: 'text', text: `echo ${secret}` }],
            },
          ],
        },
      ],
      {
        sessionId: 's',
        exportedAt: EXPORTED_AT,
        context: {
          systemPrompt: `key ${secret}`,
          tools: [{ name: 'api', parameters: { default: secret } }],
        },
        redact: (text) => text.replaceAll(secret, '[redacted]'),
      },
    )

    const jsonl = trajectoryJsonl(events)
    expect(jsonl).not.toContain(secret)
    expect(jsonl).toContain('key [redacted]')
    expect(jsonl).toContain('echo [redacted]')
  })
})

describe('trajectoryJsonl', () => {
  it('writes one JSON object per line, each ending in a newline', () => {
    const events = conversationTrajectory(TURN, { sessionId: 's', exportedAt: EXPORTED_AT })

    const lines = trajectoryJsonl(events).split('\n')

    expect(lines.at(-1)).toBe('')
    expect(lines.slice(0, -1).map((line) => JSON.parse(line) as TrajectoryEvent)).toEqual(events)
  })
})

/** The messages of TURN, each with the time its record was written. */
const TIMED_TURN: ConversationMessage[] = TURN.map((message, index) => ({
  ...message,
  timestamp: `2026-12-02T09:5${String(index)}:00.000Z`,
}))

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))

describe('exportConversationTrajectory', () => {
  it("writes a new folder with a manifest in OpenClaw's shape, the events and the session branch, mode 0600", async () => {
    const workspace = workspaceDir()

    const exported = await exportConversationTrajectory({
      workspace,
      messages: TIMED_TURN,
      sessionId: 'telegram:42/main',
      sessionKey: 'telegram:42',
      context: CONTEXT,
      folderPrefix: 'loopclaw-trajectory',
      transcriptFile: '/sessions/s.jsonl',
      exportedAt: EXPORTED_AT,
    })

    expect(exported.relativePath).toBe(
      'trajectory-exports/loopclaw-trajectory-telegram-42-main-2026-12-02T10-00-00',
    )
    expect([...readdirSync(exported.folder)].sort((a, b) => a.localeCompare(b))).toEqual([
      'artifacts.json',
      'events.jsonl',
      'manifest.json',
      'metadata.json',
      'prompts.json',
      'session-branch.json',
      'system-prompt.txt',
      'tools.json',
    ])
    const manifest = readJson(join(exported.folder, 'manifest.json')) as TrajectoryManifest
    expect(manifest).toEqual(exported.manifest)
    expect(manifest).toMatchObject({
      traceSchema: TRAJECTORY_SCHEMA,
      schemaVersion: 1,
      generatedAt: '2026-12-02T10:00:00.000Z',
      traceId: 'telegram:42/main',
      sessionId: 'telegram:42/main',
      sessionKey: 'telegram:42',
      workspaceDir: workspace,
      leafId: 'message-4',
      eventCount: 6,
      runtimeEventCount: 0,
      transcriptEventCount: 5,
      sourceFiles: { session: '/sessions/s.jsonl' },
    })
    expect(manifest.warnings).toBeUndefined()
    for (const entry of manifest.contents) {
      expect(statSync(join(exported.folder, entry.path)).size).toBe(entry.bytes)
    }
    const events = readFileSync(join(exported.folder, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as TrajectoryEvent)
    expect(events.map((event) => event.ts)).toEqual([
      '2026-12-02T10:00:00.000Z',
      '2026-12-02T09:50:00.000Z',
      '2026-12-02T09:51:00.000Z',
      '2026-12-02T09:51:00.000Z',
      '2026-12-02T09:52:00.000Z',
      '2026-12-02T09:53:00.000Z',
    ])
    expect(readJson(join(exported.folder, 'session-branch.json'))).toMatchObject([
      {
        entryId: 'message-1',
        parentEntryId: null,
        role: 'user',
        timestamp: '2026-12-02T09:50:00.000Z',
      },
      { entryId: 'message-2', parentEntryId: 'message-1', role: 'assistant' },
      { entryId: 'message-3', parentEntryId: 'message-2', role: 'user' },
      { entryId: 'message-4', parentEntryId: 'message-3', role: 'assistant' },
    ])
    expect(readFileSync(join(exported.folder, 'system-prompt.txt'), 'utf8')).toBe(
      'You are a tide assistant.',
    )
    for (const name of readdirSync(exported.folder)) {
      expect(statSync(join(exported.folder, name)).mode & 0o777).toBe(0o600)
    }
  })

  it("writes artifacts.json and prompts.json in OpenClaw's shape, from what the transcript holds", async () => {
    const workspace = workspaceDir()
    const failed: ConversationMessage[] = [
      { role: 'user', text: 'Book the ferry.' },
      { role: 'assistant', text: 'Booked.' },
      ...TURN.slice(0, 2),
      {
        role: 'user',
        text: '[tool result] port closed',
        parts: [
          { type: 'tool_result', toolUseId: 'call-1', content: 'port closed', isError: true },
        ],
      },
      { role: 'assistant', text: 'The tide table is down.' },
    ]

    const exported = await exportConversationTrajectory({
      workspace,
      messages: failed,
      sessionId: 's-1',
      sessionKey: 'telegram:42',
      context: CONTEXT,
      exportedAt: EXPORTED_AT,
    })

    const header = {
      traceSchema: TRAJECTORY_SCHEMA,
      schemaVersion: 1,
      generatedAt: '2026-12-02T10:00:00.000Z',
      traceId: 's-1',
      sessionId: 's-1',
      sessionKey: 'telegram:42',
    }
    expect(readJson(join(exported.folder, 'artifacts.json'))).toEqual({
      ...header,
      assistantTexts: ['Let me look.', 'The tide table is down.'],
      finalPromptText: 'What is the tide today?',
      toolMetas: [{ toolName: 'tide_table', toolCallId: 'call-1', isError: true }],
      lastToolError: { toolName: 'tide_table', error: 'port closed' },
    })
    expect(readJson(join(exported.folder, 'prompts.json'))).toEqual({
      ...header,
      system: 'You are a tide assistant.',
      submittedPrompts: ['Book the ferry.', 'What is the tide today?'],
      latestSubmittedPrompt: 'What is the tide today?',
    })
    expect(exported.manifest.supplementalFiles).toEqual([
      'metadata.json',
      'artifacts.json',
      'prompts.json',
    ])
  })

  it('leaves artifacts.json out while no turn has answered, and prompts.json with no prompt and no system prompt', async () => {
    const exported = await exportConversationTrajectory({
      workspace: workspaceDir(),
      messages: [],
      sessionId: 's-2',
      exportedAt: EXPORTED_AT,
    })

    expect(readdirSync(exported.folder)).not.toContain('artifacts.json')
    expect(readdirSync(exported.folder)).not.toContain('prompts.json')
    expect(exported.manifest.supplementalFiles).toEqual(['metadata.json'])
  })

  it('warns in the manifest which messages had no known time', async () => {
    const workspace = workspaceDir()
    const messages: ConversationMessage[] = [
      TURN[0]!,
      { ...TURN[3]!, timestamp: '2026-12-02T09:59:00.000Z' },
    ]

    const exported = await exportConversationTrajectory({
      workspace,
      messages,
      sessionId: 's',
      exportedAt: EXPORTED_AT,
    })

    expect(exported.untimedMessages).toBe(1)
    expect(exported.manifest.warnings).toEqual([
      expect.objectContaining({
        source: 'transcript',
        code: 'missing_timestamp',
        count: 1,
        rows: [1],
      }),
    ])
    expect(readJson(join(exported.folder, 'session-branch.json'))).toMatchObject([
      { entryId: 'message-1', timestampMissing: true },
      { entryId: 'message-2', timestamp: '2026-12-02T09:59:00.000Z' },
    ])
    expect(readdirSync(exported.folder)).not.toContain('tools.json')
  })

  it('masks a secret in every file of the bundle', async () => {
    const workspace = workspaceDir()
    const secret = ['hunter', '2-value'].join('')
    const messages: ConversationMessage[] = [{ role: 'user', text: `my key is ${secret}` }]

    const exported = await exportConversationTrajectory({
      workspace,
      messages,
      sessionId: 's',
      context: { systemPrompt: `use ${secret}`, tools: [] },
      redact: (text) => text.replaceAll(secret, '[masked]'),
      exportedAt: EXPORTED_AT,
    })

    for (const name of readdirSync(exported.folder)) {
      expect(readFileSync(join(exported.folder, name), 'utf8')).not.toContain(secret)
    }
  })

  it('writes to the folder the caller names, relative to the workspace', async () => {
    const workspace = workspaceDir()

    const exported = await exportConversationTrajectory({
      workspace,
      messages: TIMED_TURN,
      sessionId: 's',
      folder: 'traces/today',
      exportedAt: EXPORTED_AT,
    })

    expect(exported.relativePath).toBe('traces/today')
    expect(readdirSync(exported.folder)).toContain('manifest.json')
  })

  it('numbers a generated folder rather than reusing an earlier export', async () => {
    const workspace = workspaceDir()
    const base = { workspace, messages: TIMED_TURN, sessionId: 's', exportedAt: EXPORTED_AT }

    const first = await exportConversationTrajectory(base)
    const second = await exportConversationTrajectory(base)

    expect(second.relativePath).toBe(`${first.relativePath}-2`)
  })

  it('refuses an absolute or home folder, one outside the workspace, in a protected folder, or one that exists', async () => {
    const workspace = workspaceDir()
    mkdirSync(join(workspace, 'taken'))
    const base = { workspace, messages: TURN, sessionId: 's', protectedDirs: ['.loopclaw'] }

    await expect(
      exportConversationTrajectory({ ...base, folder: '/tmp/trace' }),
    ).rejects.toMatchObject({
      code: 'not_relative',
    })
    await expect(
      exportConversationTrajectory({ ...base, folder: '~/trace' }),
    ).rejects.toMatchObject({
      code: 'not_relative',
    })
    await expect(
      exportConversationTrajectory({ ...base, folder: '../trace' }),
    ).rejects.toBeInstanceOf(ConversationExportError)
    await expect(
      exportConversationTrajectory({ ...base, folder: '.loopclaw/trace' }),
    ).rejects.toMatchObject({
      code: 'protected_path',
    })
    await expect(exportConversationTrajectory({ ...base, folder: 'taken' })).rejects.toMatchObject({
      code: 'folder_exists',
    })
  })
})
