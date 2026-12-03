import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { KnowledgeDocumentExtractionInput, KnowledgeExtractionInput, KnowledgeScribe, KnowledgeScribeStatus, ScribeAdmission } from 'loopzero-agents/tools'
import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { openKnowledgeFeeds, readKnowledgeFeedSettings } from '../src/tools/knowledge-feeds.js'
import { readKnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { messageEvent } from './fakes.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-feeds-'))
  roots.push(root)
  return root
}

/** A scribe that records what it is handed; typed as the published `KnowledgeScribe` so drift fails `tsc`. */
function recordingScribe(admission: ScribeAdmission = 'queued'): KnowledgeScribe & { seen: (KnowledgeExtractionInput | KnowledgeDocumentExtractionInput)[] } {
  const seen: (KnowledgeExtractionInput | KnowledgeDocumentExtractionInput)[] = []
  return {
    seen,
    observe: (input) => {
      seen.push(input)
      return admission
    },
    setEnabled: () => undefined,
    status: () => ({}) as KnowledgeScribeStatus,
    idle: () => Promise.resolve(),
  }
}

const KNOWLEDGE_ON = { LOOPCLAW_KNOWLEDGE: 'on' }

describe('readKnowledgeFeedSettings', () => {
  it('is off with no source switched on', () => {
    const dir = workspace()

    expect(readKnowledgeFeedSettings(KNOWLEDGE_ON, readKnowledgeSettings(KNOWLEDGE_ON, dir), ['email'], dir)).toBeUndefined()
  })

  it('reads each source, the Slack bounds and the meeting-notes folder relative to the workspace', () => {
    const dir = workspace()
    const env = {
      ...KNOWLEDGE_ON,
      LOOPCLAW_KNOWLEDGE_MAIL: 'on',
      LOOPCLAW_KNOWLEDGE_SLACK: 'on',
      LOOPCLAW_KNOWLEDGE_SLACK_CHANNELS: 'C1, C2',
      LOOPCLAW_KNOWLEDGE_SLACK_WINDOW_MESSAGES: '5',
      LOOPCLAW_KNOWLEDGE_MEETING_NOTES: 'notes',
    }

    const settings = readKnowledgeFeedSettings(env, readKnowledgeSettings(env, dir), ['email', 'slack'], dir)

    expect(settings).toEqual({
      mail: true,
      slack: {
        channels: ['C1', 'C2'],
        windowMessages: 5,
        idleMs: 600_000,
        historyMessages: 200,
        historyMaxAgeMs: 30 * 86_400_000,
        historyStateFile: join(dir, '.loopclaw', 'knowledge', 'slack-history-cursors.json'),
      },
      meetingNotes: { directory: join(dir, 'notes'), stateFile: join(dir, '.loopclaw', 'knowledge', 'meeting-notes-seen.json'), intervalMs: 60_000 },
    })
  })

  it('reads the Slack history bounds, 0 reading no history, and refuses a bound that is no count', () => {
    const dir = workspace()
    const env = { ...KNOWLEDGE_ON, LOOPCLAW_KNOWLEDGE_SLACK: 'on' }
    const knowledge = readKnowledgeSettings(env, dir)

    const bounded = readKnowledgeFeedSettings({ ...env, LOOPCLAW_KNOWLEDGE_SLACK_HISTORY: '50', LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS: '7' }, knowledge, ['slack'], dir)
    const off = readKnowledgeFeedSettings({ ...env, LOOPCLAW_KNOWLEDGE_SLACK_HISTORY: '0' }, knowledge, ['slack'], dir)

    expect(bounded?.slack).toMatchObject({ historyMessages: 50, historyMaxAgeMs: 7 * 86_400_000 })
    expect(off?.slack?.historyMessages).toBe(0)
    expect(() => readKnowledgeFeedSettings({ ...env, LOOPCLAW_KNOWLEDGE_SLACK_HISTORY: 'all' }, knowledge, ['slack'], dir)).toThrow(/LOOPCLAW_KNOWLEDGE_SLACK_HISTORY must be a positive integer/)
  })

  it('refuses a source with knowledge off, mail or Slack without its channel, a bad switch and a bad bound', () => {
    const dir = workspace()
    const knowledge = readKnowledgeSettings(KNOWLEDGE_ON, dir)

    expect(() => readKnowledgeFeedSettings({ LOOPCLAW_KNOWLEDGE_MAIL: 'on' }, undefined, ['email'], dir)).toThrow(/needs LOOPCLAW_KNOWLEDGE=on/)
    expect(() => readKnowledgeFeedSettings({ LOOPCLAW_KNOWLEDGE_MAIL: 'on' }, knowledge, [], dir)).toThrow(/needs the e-mail channel/)
    expect(() => readKnowledgeFeedSettings({ LOOPCLAW_KNOWLEDGE_SLACK: 'on' }, knowledge, ['email'], dir)).toThrow(/needs the Slack channel/)
    expect(() => readKnowledgeFeedSettings({ LOOPCLAW_KNOWLEDGE_MAIL: 'yes' }, knowledge, ['email'], dir)).toThrow(LoopClawConfigError)
    expect(() => readKnowledgeFeedSettings({ LOOPCLAW_KNOWLEDGE_SLACK: 'on', LOOPCLAW_KNOWLEDGE_SLACK_IDLE_MS: '0' }, knowledge, ['slack'], dir)).toThrow(/positive integer/)
  })
})

describe('the knowledge feed hook', () => {
  const mail = (messageId: string | undefined): MessageEvent =>
    ({
      ...messageEvent('email', 'Acme renewed for 2027.', 'bruno@outside.test'),
      receivedAt: 7,
      email: { messageId, subject: 'Renewal', fromAddress: 'bruno@outside.test', fromName: 'Bruno', recipients: [], attachmentCount: 0, raw: null },
    }) as unknown as MessageEvent

  const slack = (channelId: string, type: 'group' | 'dm'): MessageEvent =>
    ({
      ...messageEvent('slack', 'billing moves to Postgres', 'U7'),
      channel: { id: channelId, type },
      slack: { teamId: undefined, channelId, userId: 'U7', ts: '1.1', raw: null },
    }) as unknown as MessageEvent

  it('hands a received mail to the scribe sourced as that mail, and lets it through', async () => {
    const scribe = recordingScribe()
    const feeds = openKnowledgeFeeds({ mail: true }, scribe, () => undefined)

    const decision = await feeds?.hook?.pre_inbound?.({ event: mail('m-1@outside.test') })

    expect(decision).toBeUndefined()
    expect(scribe.seen).toEqual([
      {
        conversationId: 'mail:m-1@outside.test',
        documents: [{ origin: { kind: 'mail', messageId: 'm-1@outside.test', from: 'bruno@outside.test', subject: 'Renewal', receivedAt: 7 }, text: 'From: Bruno <bruno@outside.test>\nSubject: Renewal\n\nAcme renewed for 2027.' }],
      },
    ])
  })

  it('gathers only the listed Slack channels, never a direct message, and hands the window over on stop', async () => {
    const scribe = recordingScribe()
    const feeds = openKnowledgeFeeds({ mail: false, slack: { channels: ['C1'], windowMessages: 20, idleMs: 60_000, historyMessages: 0, historyMaxAgeMs: 86_400_000, historyStateFile: join(workspace(), 'unread.json') } }, scribe, () => undefined)

    await feeds?.hook?.pre_inbound?.({ event: slack('C1', 'group') })
    await feeds?.hook?.pre_inbound?.({ event: slack('C2', 'group') })
    await feeds?.hook?.pre_inbound?.({ event: slack('D1', 'dm') })
    await feeds?.hook?.pre_inbound?.({ event: mail('m-2') })
    await feeds?.stop()

    expect(scribe.seen.map((input) => input.conversationId)).toEqual(['chat:slack:C1:1.1'])
  })

  it('says in one line when a mail is not read for the budget, and still lets it through', async () => {
    const lines: string[] = []
    const feeds = openKnowledgeFeeds({ mail: true }, recordingScribe('budget_exhausted'), (line) => lines.push(line))

    const decision = await feeds?.hook?.pre_inbound?.({ event: mail('m-3') })

    expect(decision).toBeUndefined()
    expect(lines).toEqual(["loopclaw-knowledge: mail:m-3: not read, the scribe's daily budget is used up"])
  })

  it('runs no feed without a scribe, and says so', () => {
    const lines: string[] = []

    expect(openKnowledgeFeeds({ mail: true }, undefined, (line) => lines.push(line))).toBeUndefined()
    expect(lines[0]).toMatch(/needs a model/)
  })
})
