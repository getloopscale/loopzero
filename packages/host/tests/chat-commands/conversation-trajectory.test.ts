import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  type ConversationContext,
  ConversationExportError,
  conversationTrajectory,
  exportConversationTrajectory,
  TRAJECTORY_SCHEMA,
  type TrajectoryEvent,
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
const TURN: SessionMessage[] = [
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

  it('stamps every event with the schema, the session and the export time', () => {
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
        ts: '2026-12-02T10:00:00.000Z',
      })
    }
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

describe('exportConversationTrajectory', () => {
  it('writes a new .jsonl file in the workspace, named for the time, mode 0600', async () => {
    const workspace = workspaceDir()

    const exported = await exportConversationTrajectory({
      workspace,
      messages: TURN,
      sessionId: 's',
      context: CONTEXT,
      filePrefix: 'loopclaw-trajectory',
      exportedAt: EXPORTED_AT,
    })

    expect(exported.relativePath).toBe('loopclaw-trajectory-2026-12-02T10-00-00.jsonl')
    expect(exported.messages).toBe(4)
    expect(exported.events).toBe(6)
    expect(readFileSync(exported.file, 'utf8').trim().split('\n')).toHaveLength(6)
    expect(statSync(exported.file).mode & 0o777).toBe(0o600)
  })

  it('refuses a given path that is not a .jsonl file, outside the workspace or in a protected folder', async () => {
    const workspace = workspaceDir()
    const base = { workspace, messages: TURN, sessionId: 's', protectedDirs: ['.loopclaw'] }

    await expect(
      exportConversationTrajectory({ ...base, path: 'trace.html' }),
    ).rejects.toMatchObject({
      code: 'not_jsonl',
    })
    await expect(
      exportConversationTrajectory({ ...base, path: '../trace.jsonl' }),
    ).rejects.toBeInstanceOf(ConversationExportError)
    await expect(
      exportConversationTrajectory({ ...base, path: '.loopclaw/trace.jsonl' }),
    ).rejects.toMatchObject({ code: 'protected_path' })
  })
})
