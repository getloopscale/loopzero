import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  createKnowledgeChatHistory,
  slackChannelHistory,
  type SlackHistoryClient,
} from '../../src/knowledge/knowledge-chat-history.js'
import {
  createKnowledgeChatScribe,
  KnowledgeDocumentScribeError,
} from '../../src/knowledge/knowledge-document-scribes.js'
import type { KnowledgeDocumentExtractionInput } from '../../src/knowledge/knowledge-extractor.js'
import type { ScribeAdmission } from '../../src/knowledge/knowledge-scribe.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const stateFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-history-'))
  dirs.push(dir)
  return join(dir, 'slack-history.json')
}

interface SlackItem {
  readonly ts: string
  readonly user?: string
  readonly text?: string
  readonly subtype?: string
  readonly bot_id?: string
}

/**
 * A Slack Web API client over fixed channel histories, shaped as `conversations.history` and
 * `users.conversations` answer (newest first, `has_more` and `response_metadata.next_cursor`).
 */
function slackClient(histories: Record<string, SlackItem[]>, pageSize = 2) {
  const calls: {
    channel: string
    oldest?: string
    latest?: string
    cursor?: string
    limit?: number
  }[] = []
  const client: SlackHistoryClient = {
    conversations: {
      history: (args) => {
        calls.push(args)
        const all = [...(histories[args.channel] ?? [])]
          .filter(
            (item) =>
              (args.oldest === undefined || Number(item.ts) > Number(args.oldest)) &&
              (args.latest === undefined || Number(item.ts) < Number(args.latest)),
          )
          .sort((a, b) => Number(b.ts) - Number(a.ts))
        const start = args.cursor === undefined ? 0 : Number(args.cursor)
        const size = Math.min(args.limit ?? 100, pageSize)
        const page = all.slice(start, start + size)
        const more = start + size < all.length
        return Promise.resolve({
          ok: true,
          messages: page,
          has_more: more,
          response_metadata: { next_cursor: more ? String(start + size) : '' },
        })
      },
    },
    users: {
      conversations: () =>
        Promise.resolve({
          ok: true,
          channels: Object.keys(histories).map((id) => ({ id })),
          response_metadata: { next_cursor: '' },
        }),
    },
  }
  return { client, calls }
}

/** The scribe the chat windows go to: it keeps each batch and answers `queued`. */
function scribe(answer: ScribeAdmission = 'queued') {
  const batches: KnowledgeDocumentExtractionInput[] = []
  return {
    batches,
    observe: (input: KnowledgeDocumentExtractionInput): ScribeAdmission => {
      batches.push(input)
      return answer
    },
  }
}

const NOW = Date.parse('2026-12-03T12:00:00Z')
const tsAt = (iso: string): string => (Date.parse(iso) / 1000).toFixed(6)

describe('slackChannelHistory', () => {
  it('reads the channels the bot is in, newest first, leaving out bot messages, its own and joins', async () => {
    const { client } = slackClient(
      {
        C1: [
          { ts: '100.000001', user: 'U1', text: 'billing moves to Postgres' },
          { ts: '101.000001', user: 'UBOT', text: 'my own reply' },
          { ts: '102.000001', bot_id: 'B1', text: 'deploy bot' },
          { ts: '103.000001', user: 'U2', subtype: 'channel_join', text: 'joined' },
          { ts: '104.000001', user: 'U3', subtype: 'thread_broadcast', text: 'also in channel' },
        ],
      },
      10,
    )
    const source = slackChannelHistory(client, { botUserId: 'UBOT' })

    const page = await source.page('C1', { limit: 10 })

    expect(await source.channels()).toEqual(['C1'])
    expect(page.messages.map((message) => message.messageId)).toEqual(['104.000001', '100.000001'])
    expect(page.messages[1]).toEqual({
      messageId: '100.000001',
      author: 'U1',
      postedAt: 100_000,
      text: 'billing moves to Postgres',
    })
  })
})

describe('createKnowledgeChatHistory', () => {
  it('hands each channel its history once, oldest first, and a restart reads only what came after', async () => {
    const histories = {
      C1: [
        { ts: tsAt('2026-12-03T09:00:00Z'), user: 'U1', text: 'billing moves to Postgres' },
        { ts: tsAt('2026-12-03T09:05:00Z'), user: 'U2', text: 'the Lisbon office opens in March' },
      ],
    }
    const { client } = slackClient(histories)
    const file = stateFile()
    const first = scribe()
    const chat = createKnowledgeChatScribe({ scribe: first, maxMessages: 20, idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat,
      stateFile: file,
      now: () => NOW,
    })

    const report = await history.backfill()
    chat.flush()
    await history.settled()

    expect(report).toEqual([{ channelId: 'C1', read: 2, truncated: false }])
    expect(first.batches.map((batch) => batch.documents.map((document) => document.text))).toEqual([
      ['billing moves to Postgres', 'the Lisbon office opens in March'],
    ])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      format: 'loopzero-chat-history-cursors-v1',
      channels: { 'slack:C1': tsAt('2026-12-03T09:05:00Z') },
    })

    histories.C1.push({
      ts: tsAt('2026-12-03T10:00:00Z'),
      user: 'U1',
      text: 'the vendor contract was signed',
    })
    const second = scribe()
    const again = createKnowledgeChatScribe({ scribe: second, maxMessages: 20, idleMs: 60_000 })
    const restarted = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat: again,
      stateFile: file,
      now: () => NOW,
    })
    await restarted.backfill()
    again.flush()

    expect(second.batches.map((batch) => batch.documents.map((document) => document.text))).toEqual(
      [['the vendor contract was signed']],
    )
  })

  it('reads at most maxMessages per channel, the newest ones, and says the history was cut', async () => {
    const items = Array.from({ length: 7 }, (_, n) => ({
      ts: tsAt(`2026-12-03T0${String(n)}:00:00Z`),
      user: 'U1',
      text: `message ${String(n)}`,
    }))
    const { client, calls } = slackClient({ C1: items })
    const first = scribe()
    const chat = createKnowledgeChatScribe({ scribe: first, maxMessages: 50, idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat,
      stateFile: stateFile(),
      maxMessagesPerChannel: 3,
      now: () => NOW,
    })

    const report = await history.backfill()
    chat.flush()

    expect(report).toEqual([{ channelId: 'C1', read: 3, truncated: true }])
    expect(first.batches[0]?.documents.map((document) => document.text)).toEqual([
      'message 4',
      'message 5',
      'message 6',
    ])
    // Every request stops at the start: what arrives later comes through the live feed.
    expect(calls.every((call) => call.latest === (NOW / 1000).toFixed(6))).toBe(true)
  })

  it('reads no further back than maxAgeMs on the first start', async () => {
    const { client, calls } = slackClient({
      C1: [{ ts: tsAt('2026-12-03T11:00:00Z'), user: 'U1', text: 'recent' }],
    })
    const chat = createKnowledgeChatScribe({ scribe: scribe(), idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat,
      stateFile: stateFile(),
      maxAgeMs: 3_600_000,
      now: () => NOW,
    })

    await history.backfill()

    expect(calls[0]?.oldest).toBe(((NOW - 3_600_000) / 1000).toFixed(6))
  })

  it('moves the cursor past a live message once its window is handed over', async () => {
    const { client } = slackClient({ C1: [] })
    const file = stateFile()
    const chat = createKnowledgeChatScribe({ scribe: scribe(), idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat,
      stateFile: file,
      now: () => NOW,
    })

    chat.observe({
      platform: 'slack',
      channelId: 'C1',
      messageId: '1764759600.000100',
      author: 'U1',
      postedAt: NOW,
      text: 'live news',
    })
    chat.flush()
    await history.settled()

    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      channels: { 'slack:C1': '1764759600.000100' },
    })
  })

  it('keeps the cursor where it was when the scribe refused the window, so the next start reads it again', async () => {
    const { client } = slackClient({
      C1: [{ ts: tsAt('2026-12-03T09:00:00Z'), user: 'U1', text: 'over budget' }],
    })
    const file = stateFile()
    const chat = createKnowledgeChatScribe({ scribe: scribe('budget_exhausted'), idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(client),
      chat,
      stateFile: file,
      now: () => NOW,
    })

    await history.backfill()
    chat.flush()
    await history.settled()

    expect(() => readFileSync(file, 'utf8')).toThrow()
  })

  it('reports a channel it could not read and reads the others', async () => {
    const { client } = slackClient({ C1: [{ ts: '100.000001', user: 'U1', text: 'fine' }] })
    const failing: SlackHistoryClient = {
      ...client,
      users: {
        conversations: () => Promise.resolve({ ok: true, channels: [{ id: 'C0' }, { id: 'C1' }] }),
      },
      conversations: {
        history: (args) =>
          args.channel === 'C0'
            ? Promise.reject(
                Object.assign(new Error('An API error occurred: missing_scope'), {
                  data: { error: 'missing_scope' },
                }),
              )
            : client.conversations.history(args),
      },
    }
    const errors: string[] = []
    const chat = createKnowledgeChatScribe({ scribe: scribe(), idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source: slackChannelHistory(failing),
      chat,
      stateFile: stateFile(),
      now: () => NOW,
      onError: (error, channelId) =>
        errors.push(`${channelId}: ${error instanceof Error ? error.message : String(error)}`),
    })

    const report = await history.backfill()

    expect(report).toEqual([{ channelId: 'C1', read: 1, truncated: false }])
    expect(errors).toEqual(['C0: An API error occurred: missing_scope'])
  })

  it('reads only the channels it is given, and refuses a state file that is not its own', async () => {
    const { client } = slackClient({ C1: [], C2: [] })
    const source = slackChannelHistory(client, { channels: ['C2'] })
    expect(await source.channels()).toEqual(['C2'])

    const file = stateFile()
    writeFileSync(file, '{"format":"something-else"}')
    const chat = createKnowledgeChatScribe({ scribe: scribe(), idleMs: 60_000 })
    const history = createKnowledgeChatHistory({
      platform: 'slack',
      source,
      chat,
      stateFile: file,
      now: () => NOW,
    })
    await expect(history.backfill()).rejects.toThrow(KnowledgeDocumentScribeError)
  })
})
