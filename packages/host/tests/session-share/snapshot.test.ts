import type { SessionMessage } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import {
  buildSessionSnapshot,
  parseSessionSnapshot,
  SessionShareError,
  type SessionSnapshot,
} from '../../src/session-share/index.js'

const NOW = () => new Date('2026-11-30T12:00:00Z')
const SECRET = 'sk-live-configured-value-1234567890'

const structured: SessionMessage[] = [
  {
    role: 'user',
    text: 'Check the deploy',
    parts: [{ type: 'text', text: `Check the deploy, my key is ${SECRET}` }],
  },
  {
    role: 'assistant',
    text: '[tool call] shell_exec',
    parts: [
      { type: 'text', text: 'Looking.' },
      {
        type: 'tool_use',
        id: 'call-1',
        name: 'shell_exec',
        input: { command: 'cat /etc/secret-path' },
      },
    ],
  },
  {
    role: 'user',
    text: '[tool result] ok',
    parts: [{ type: 'tool_result', toolUseId: 'call-1', content: `deployed with ${SECRET}` }],
  },
  { role: 'assistant', text: 'Deployed.', parts: [{ type: 'text', text: 'Deployed.' }] },
]

describe('buildSessionSnapshot', () => {
  it('keeps user and assistant text, names tool calls and drops their output and input by default', () => {
    const snapshot = buildSessionSnapshot(structured, {
      title: 'Deploy check',
      source: 'loopclaw',
      owner: 'telegram:1',
      participants: ['telegram:1', 'telegram:2'],
      secrets: [SECRET],
      now: NOW,
    })
    expect(snapshot.messages).toEqual([
      { role: 'user', text: 'Check the deploy, my key is [redacted]' },
      { role: 'assistant', text: 'Looking.', toolCalls: [{ name: 'shell_exec' }] },
      { role: 'assistant', text: 'Deployed.' },
    ])
    expect(snapshot.toolCallCount).toBe(1)
    expect(snapshot.participants).toEqual(['telegram:2'])
    expect(snapshot.updatedAt).toBe('2026-11-30T12:00:00.000Z')
    expect(JSON.stringify(snapshot)).not.toContain(SECRET)
    expect(JSON.stringify(snapshot)).not.toContain('/etc/secret-path')
  })

  it('keeps masked tool output when asked to', () => {
    const snapshot = buildSessionSnapshot(structured, {
      title: 't',
      source: 's',
      secrets: [SECRET],
      toolOutput: 'keep',
    })
    expect(snapshot.messages[1]?.toolCalls).toEqual([
      { name: 'shell_exec', output: 'deployed with [redacted]' },
    ])
  })

  it('masks credential shapes it was not told about', () => {
    const token = 'ghp_' + 'a'.repeat(36)
    const snapshot = buildSessionSnapshot([{ role: 'user', text: `token ${token}` }], {
      title: 't',
      source: 's',
    })
    expect(snapshot.messages[0]?.text).not.toContain(token)
  })

  it('reads flat transcripts: tool call lines become calls and a result joins the latest call', () => {
    const snapshot = buildSessionSnapshot(
      [
        { role: 'assistant', text: 'Reading.\n[tool call] read_file' },
        { role: 'user', text: '[tool result] file body' },
      ],
      { title: 't', source: 's', toolOutput: 'keep' },
    )
    expect(snapshot.messages).toEqual([
      {
        role: 'assistant',
        text: 'Reading.',
        toolCalls: [{ name: 'read_file', output: 'file body' }],
      },
    ])
  })

  it('keeps the newest messages and clips long text, marking the snapshot truncated', () => {
    const many: SessionMessage[] = Array.from({ length: 5 }, (_, index) => ({
      role: 'user',
      text: `m${String(index)} ${'x'.repeat(50)}`,
    }))
    const snapshot = buildSessionSnapshot(many, {
      title: 't',
      source: 's',
      limits: { maxMessages: 2, maxTextChars: 10 },
    })
    expect(snapshot.messages.map((message) => message.text)).toEqual(['m3 xxxxxx…', 'm4 xxxxxx…'])
    expect(snapshot.truncated).toBe(true)
  })

  it('refuses a session with nothing to share', () => {
    expect(() =>
      buildSessionSnapshot([{ role: 'user', text: '   ' }], { title: 't', source: 's' }),
    ).toThrow(SessionShareError)
  })
})

describe('parseSessionSnapshot', () => {
  const valid: SessionSnapshot = {
    version: 1,
    title: 'Pairing session',
    source: 'claude',
    owner: 'ana',
    participants: ['bo'],
    updatedAt: '2026-11-30T10:00:00Z',
    messages: [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello', toolCalls: [{ name: 'grep' }] },
    ],
    toolCallCount: 1,
    truncated: false,
  }

  it('accepts a valid snapshot and masks its text again', () => {
    const token = 'ghp_' + 'b'.repeat(36)
    const parsed = parseSessionSnapshot({
      ...valid,
      messages: [{ role: 'user', text: `use ${token}` }],
    })
    expect(parsed.messages[0]?.text).not.toContain(token)
    expect(parsed.updatedAt).toBe('2026-11-30T10:00:00.000Z')
  })

  it.each([
    ['an unknown field', { ...valid, extra: 1 }, /unknown fields: extra/],
    ['another version', { ...valid, version: 2 }, /version must be 1/],
    ['an unknown role', { ...valid, messages: [{ role: 'system', text: 'x' }] }, /role must be/],
    ['no messages', { ...valid, messages: [] }, /non-empty array/],
    [
      'a blank message',
      { ...valid, messages: [{ role: 'user', text: '' }] },
      /neither text nor tool calls/,
    ],
    ['a bad date', { ...valid, updatedAt: 'yesterday' }, /ISO 8601/],
  ])('refuses %s', (_name, raw, message) => {
    expect(() => parseSessionSnapshot(raw)).toThrow(message)
  })

  it('refuses more messages than the limit', () => {
    expect(() => parseSessionSnapshot(valid, { maxMessages: 1 })).toThrow(/more than 1 entries/)
  })
})
