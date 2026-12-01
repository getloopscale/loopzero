import { describe, expect, it } from 'vitest'

import {
  createProgressDraft,
  readableNote,
  renderProgressDraft,
  shortenMiddle,
  type DraftSendResult,
  type ProgressCard,
} from '../../src/sessions/index.js'
import { manualClock } from './manual-clock.js'

const card: ProgressCard = {
  plan: [
    { step: 'Read the logs', status: 'completed' },
    { step: 'Find the cause', status: 'in_progress' },
    { step: 'Write the fix', status: 'pending' },
  ],
  markdown: '## Notes\n- The **cron** job [fails](http://x) at 03:00',
  updatedAt: 0,
}

describe('renderProgressDraft', () => {
  it('shows the label with the counts, the plan as a checklist, the note as text and the tool log', () => {
    expect(
      renderProgressDraft({
        label: 'Working',
        headline: 'Looking at the scheduler',
        card,
        tools: [
          { callId: '1', name: 'read_file', detail: 'logs/cron.log', state: 'done' },
          { callId: '2', name: 'shell_exec', detail: 'grep error', state: 'running' },
        ],
      }),
    ).toBe(
      [
        'Working · 1/3 steps · 2 tool calls',
        'Looking at the scheduler',
        '✅ Read the logs',
        '▸ Find the cause',
        '▢ Write the fix',
        'Notes',
        'The cron job fails at 03:00',
        '✓ read_file logs/cron.log',
        '… shell_exec grep error',
      ].join('\n'),
    )
  })

  it('becomes a summary when finished: how it ended and the tools used, with counts', () => {
    const text = renderProgressDraft({
      label: 'Working',
      tools: [
        { callId: '1', name: 'read_file', state: 'done' },
        { callId: '2', name: 'read_file', state: 'done' },
        { callId: '3', name: 'web_fetch', state: 'failed' },
      ],
      finished: { failed: false },
    })
    expect(text).toBe('Done · 3 tool calls · 1 failed\nTools: read_file ×2, web_fetch')
  })

  it('keeps only the newest tool rows and cuts long details in the middle', () => {
    const tools = Array.from({ length: 12 }, (_, index) => ({
      callId: String(index),
      name: 'read_file',
      detail: `/very/long/path/number/${String(index)}/${'x'.repeat(200)}/file.ts`,
      state: 'done' as const,
    }))
    const lines = renderProgressDraft(
      { label: 'Working', tools },
      { maxLines: 4, maxLineChars: 60 },
    ).split('\n')
    expect(lines).toHaveLength(5)
    expect(
      lines.slice(1).every((line) => Array.from(line).length <= 60 && line.endsWith('/file.ts')),
    ).toBe(true)
  })

  it('fits the platform limit by dropping tool rows first', () => {
    const tools = Array.from({ length: 8 }, (_, index) => ({
      callId: String(index),
      name: `tool_${String(index)}`,
      state: 'done' as const,
    }))
    const text = renderProgressDraft({ label: 'Working', card, tools }, { maxChars: 140 })
    expect(Array.from(text).length).toBeLessThanOrEqual(140)
    expect(text).toContain('▸ Find the cause')
    expect(text).not.toContain('tool_0')
  })
})

describe('shortenMiddle and readableNote', () => {
  it('keeps the end of a long path', () => {
    expect(shortenMiddle('abcdefghij', 5)).toBe('ab…ij')
  })
  it('drops markup and HTML', () => {
    expect(readableNote('# Title\n<b>bold</b> and `code`\n\n> quote')).toBe(
      'Title\nbold and code\nquote',
    )
  })
})

function draftFixture(results: { send?: DraftSendResult; edit?: DraftSendResult } = {}) {
  const clock = manualClock()
  const sent: string[] = []
  const edits: string[] = []
  const errors: string[] = []
  const draft = createProgressDraft({
    send: async (text) => (sent.push(text), results.send ?? { ok: true, messageId: 'm1' }),
    edit: async (_id, text) => (edits.push(text), results.edit ?? { ok: true, messageId: 'm1' }),
    onError: (error) => errors.push(error.code),
    timers: clock.timers,
    clock: clock.now,
  })
  return { clock, sent, edits, errors, draft }
}

describe('createProgressDraft', () => {
  it('shows nothing for a turn that ends before the start delay', async () => {
    const { clock, sent, edits, draft } = draftFixture()
    draft.toolStarted('1', 'read_file')
    draft.toolFinished('1', false)
    await clock.advance(1_000)
    await draft.finish({ failed: false })
    await clock.advance(5_000)
    expect(sent).toEqual([])
    expect(edits).toEqual([])
  })

  it('sends one message after the start delay, edits it as tools move, and ends as the summary', async () => {
    const { clock, sent, edits, draft } = draftFixture()
    draft.toolStarted('1', 'read_file', 'a.ts')
    await clock.advance(1_500)
    expect(sent).toEqual(['Working · 1 tool call\n… read_file a.ts'])
    draft.toolFinished('1', false)
    await clock.advance(1_000)
    expect(edits).toEqual(['Working · 1 tool call\n✓ read_file a.ts'])
    await draft.finish({ failed: false })
    expect(edits.at(-1)).toBe('Done · 1 tool call\nTools: read_file')
    expect(draft.messageId).toBe('m1')
  })

  it('folds changes made within the edit interval into one edit carrying the latest text', async () => {
    const { clock, edits, draft } = draftFixture()
    draft.toolStarted('1', 'a')
    await clock.advance(1_500)
    draft.toolFinished('1', false)
    await clock.advance(1_000)
    draft.toolStarted('2', 'b')
    draft.toolFinished('2', false)
    draft.toolStarted('3', 'c')
    await clock.advance(300)
    expect(edits).toHaveLength(1)
    await clock.advance(700)
    expect(edits).toHaveLength(2)
    expect(edits[1]).toContain('… c')
  })

  it('shows a plan written to the card at once, with no start delay', async () => {
    const { clock, sent, draft } = draftFixture()
    draft.card(card)
    await clock.advance(0)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('▸ Find the cause')
  })

  it('stops updating after an edit is refused, and says so once', async () => {
    const { clock, edits, errors, draft } = draftFixture({
      edit: { ok: false, error: { code: 'edit_unsupported' } },
    })
    draft.toolStarted('1', 'a')
    await clock.advance(1_500)
    draft.toolFinished('1', false)
    await clock.advance(1_000)
    draft.toolStarted('2', 'b')
    await clock.advance(5_000)
    await draft.finish({ failed: false })
    expect(edits).toHaveLength(1)
    expect(errors).toEqual(['edit_unsupported'])
  })
})
