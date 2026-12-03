import { isAbsolute, join, resolve } from 'node:path'

import type { EmailMessageEvent, GatewayHook, SlackMessageEvent } from 'loopzero-gateway'
import {
  createKnowledgeChatHistory,
  createKnowledgeChatScribe,
  createMeetingNotesScribe,
  knowledgeMailInput,
  slackChannelHistory,
  type KnowledgeChatHistory,
  type KnowledgeChatScribe,
  type SlackHistoryClient,
  type KnowledgeScribe,
  type ScribeAdmission,
} from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { KnowledgeSettings } from './knowledge-settings.js'

/**
 * The document scribes of the knowledge store (OC-121): what the owner receives feeds it, read by
 * the same bounded scribe as the owner's chats. Each source is switched on by its own variable and
 * needs `LOOPCLAW_KNOWLEDGE=on`:
 *
 * - `LOOPCLAW_KNOWLEDGE_MAIL=on`: every mail the e-mail channel (`LOOPCLAW_EMAIL_*`) receives, the
 *   same inbound mail the e-mail trigger reads. No second mailbox connection.
 * - `LOOPCLAW_KNOWLEDGE_SLACK=on`: the messages of the Slack channels the bot is in, gathered per
 *   channel into windows (`LOOPCLAW_KNOWLEDGE_SLACK_WINDOW_MESSAGES`, 20;
 *   `LOOPCLAW_KNOWLEDGE_SLACK_IDLE_MS`, 600000), optionally only the channels
 *   `LOOPCLAW_KNOWLEDGE_SLACK_CHANNELS` lists. Direct messages are left to the chat scribe. Once
 *   the Slack account has started, the history of those channels is read too, through the
 *   adapter's own client: at most `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY` messages per channel (200;
 *   `0` reads none), no older than `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS` days (30) on the first
 *   start, and after that only what came after the cursor kept in
 *   `<workspace>/.loopclaw/knowledge/slack-history-cursors.json`.
 * - `LOOPCLAW_KNOWLEDGE_MEETING_NOTES=<folder>`: Markdown and plain-text transcripts dropped in a
 *   folder (relative to the workspace), looked at every `LOOPCLAW_KNOWLEDGE_MEETING_NOTES_INTERVAL_MS`
 *   (60000).
 *
 * The scribe only observes: a mail or a Slack message goes on to the e-mail trigger, the owner
 * policy and the chat as before. Every record it keeps is sourced as the mail, message or file it
 * came from, and recall never injects such a record's words into a chat: it only names its id.
 */
export interface KnowledgeFeedSettings {
  readonly mail: boolean
  readonly slack?: {
    /** Only these channel ids; empty: every channel the bot is in. */
    readonly channels: readonly string[]
    readonly windowMessages: number
    readonly idleMs: number
    /** Messages of history read per channel at start; 0 reads none. */
    readonly historyMessages: number
    /** How far back the first read goes, in milliseconds. */
    readonly historyMaxAgeMs: number
    /** The cursor file of the history. */
    readonly historyStateFile: string
  }
  readonly meetingNotes?: {
    readonly directory: string
    /** Which transcripts were already handed over: `<workspace>/.loopclaw/knowledge/meeting-notes-seen.json`. */
    readonly stateFile: string
    readonly intervalMs: number
  }
}

const DEFAULT_SLACK_WINDOW_MESSAGES = 20
const DEFAULT_SLACK_IDLE_MS = 600_000
const DEFAULT_SLACK_HISTORY_MESSAGES = 200
const DEFAULT_SLACK_HISTORY_DAYS = 30
const DAY_MS = 86_400_000
const DEFAULT_MEETING_NOTES_INTERVAL_MS = 60_000

/**
 * The document scribes the environment turns on, or `undefined` for none. Refuses, before anything
 * starts, a switch other than `on`/`off`, a bound that is not a positive integer, a source with
 * `LOOPCLAW_KNOWLEDGE` off, and mail or Slack without that channel configured.
 */
export function readKnowledgeFeedSettings(
  env: Readonly<Record<string, string | undefined>>,
  knowledge: KnowledgeSettings | undefined,
  platforms: readonly string[],
  workspace: string,
): KnowledgeFeedSettings | undefined {
  const mail = onOff(env, 'LOOPCLAW_KNOWLEDGE_MAIL')
  const slack = onOff(env, 'LOOPCLAW_KNOWLEDGE_SLACK')
  const notesFolder = (env.LOOPCLAW_KNOWLEDGE_MEETING_NOTES ?? '').trim()
  if (!mail && !slack && notesFolder === '') return undefined
  const asked = [mail ? 'LOOPCLAW_KNOWLEDGE_MAIL' : '', slack ? 'LOOPCLAW_KNOWLEDGE_SLACK' : '', notesFolder === '' ? '' : 'LOOPCLAW_KNOWLEDGE_MEETING_NOTES'].filter((name) => name !== '')
  if (knowledge === undefined) {
    throw new LoopClawConfigError(`${asked.join(', ')} needs LOOPCLAW_KNOWLEDGE=on`, { variable: asked[0] })
  }
  if (mail && !platforms.includes('email')) {
    throw new LoopClawConfigError('LOOPCLAW_KNOWLEDGE_MAIL=on needs the e-mail channel (LOOPCLAW_EMAIL_ADDRESS and the rest of LOOPCLAW_EMAIL_*)', { variable: 'LOOPCLAW_KNOWLEDGE_MAIL' })
  }
  if (slack && !platforms.includes('slack')) {
    throw new LoopClawConfigError('LOOPCLAW_KNOWLEDGE_SLACK=on needs the Slack channel (LOOPCLAW_SLACK_BOT_TOKEN and LOOPCLAW_SLACK_APP_TOKEN)', { variable: 'LOOPCLAW_KNOWLEDGE_SLACK' })
  }
  return {
    mail,
    ...(slack
      ? {
          slack: {
            channels: (env.LOOPCLAW_KNOWLEDGE_SLACK_CHANNELS ?? '').split(',').map((id) => id.trim()).filter((id) => id !== ''),
            windowMessages: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SLACK_WINDOW_MESSAGES', DEFAULT_SLACK_WINDOW_MESSAGES),
            idleMs: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SLACK_IDLE_MS', DEFAULT_SLACK_IDLE_MS),
            historyMessages: env.LOOPCLAW_KNOWLEDGE_SLACK_HISTORY === '0' ? 0 : positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SLACK_HISTORY', DEFAULT_SLACK_HISTORY_MESSAGES),
            historyMaxAgeMs: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS', DEFAULT_SLACK_HISTORY_DAYS) * DAY_MS,
            historyStateFile: join(workspace, '.loopclaw', 'knowledge', 'slack-history-cursors.json'),
          },
        }
      : {}),
    ...(notesFolder === ''
      ? {}
      : {
          meetingNotes: {
            directory: isAbsolute(notesFolder) ? notesFolder : resolve(workspace, notesFolder),
            stateFile: join(workspace, '.loopclaw', 'knowledge', 'meeting-notes-seen.json'),
            intervalMs: positiveInteger(env, 'LOOPCLAW_KNOWLEDGE_MEETING_NOTES_INTERVAL_MS', DEFAULT_MEETING_NOTES_INTERVAL_MS),
          },
        }),
  }
}

/** The running document scribes: the gateway hook that observes mail and Slack, and the meeting-notes watcher. */
export interface KnowledgeFeeds {
  /** Runs first of all hooks and blocks nothing; absent with neither mail nor Slack on. */
  readonly hook?: GatewayHook
  /** Scans now and then on its interval. */
  start(): void
  /**
   * Read the history of the Slack channels once the Slack account has started, through the client
   * its adapter exposes (`getApp().client`). Never rejects: what it read or could not read is one
   * line each. Does nothing with Slack off or its history set to 0.
   */
  readHistory(slackAdapter: unknown): Promise<void>
  /** Hands the open Slack windows over and stops the meeting-notes watcher. */
  stop(): Promise<void>
}

/**
 * The scribes `settings` turns on, over `scribe`. Without a scribe (no JSON-only model call), none
 * runs and one line says so. Every source the scribe refuses for its budget or queue is one line;
 * a failed meeting-notes scan is one line, and the next scan runs all the same.
 */
export function openKnowledgeFeeds(
  settings: KnowledgeFeedSettings | undefined,
  scribe: KnowledgeScribe | undefined,
  write: (line: string) => void,
): KnowledgeFeeds | undefined {
  if (settings === undefined) return undefined
  if (scribe === undefined) {
    write('loopclaw-knowledge: mail, Slack and meeting notes are not read: the knowledge scribe needs a model (LOOPCLAW_MODEL)')
    return undefined
  }
  const refused = (admission: ScribeAdmission, id: string): void => {
    if (admission === 'budget_exhausted' || admission === 'queue_full') write(`loopclaw-knowledge: ${id}: not read, the scribe's ${admission === 'queue_full' ? 'queue is full' : 'daily budget is used up'}`)
  }
  const chat =
    settings.slack === undefined
      ? undefined
      : createKnowledgeChatScribe({ scribe, maxMessages: settings.slack.windowMessages, idleMs: settings.slack.idleMs, onAdmission: refused })
  const notes =
    settings.meetingNotes === undefined
      ? undefined
      : createMeetingNotesScribe({
          directory: settings.meetingNotes.directory,
          stateFile: settings.meetingNotes.stateFile,
          scribe,
          onAdmission: refused,
          onError: (error) => {
            write(`loopclaw-knowledge: meeting notes scan failed: ${error instanceof Error ? error.message : String(error)}`)
          },
        })
  const hook = settings.mail || chat !== undefined ? feedHook(settings, scribe, chat, refused, write) : undefined
  let history: KnowledgeChatHistory | undefined
  return {
    ...(hook === undefined ? {} : { hook }),
    start: () => {
      if (notes !== undefined && settings.meetingNotes !== undefined) notes.start(settings.meetingNotes.intervalMs)
    },
    readHistory: async (slackAdapter) => {
      const slack = settings.slack
      if (chat === undefined || slack === undefined || slack.historyMessages === 0) return
      const client = slackClientOf(slackAdapter)
      if (client === undefined) {
        write('loopclaw-knowledge: Slack history not read: the Slack adapter exposes no client')
        return
      }
      try {
        const botUserId = (slackAdapter as { getBotUserId?: () => string | undefined }).getBotUserId?.()
        history = createKnowledgeChatHistory({
          platform: 'slack',
          source: slackChannelHistory(client, { channels: slack.channels, ...(botUserId === undefined ? {} : { botUserId }) }),
          chat,
          stateFile: slack.historyStateFile,
          maxMessagesPerChannel: slack.historyMessages,
          maxAgeMs: slack.historyMaxAgeMs,
          onError: (error, channelId) => {
            write(`loopclaw-knowledge: Slack history of ${channelId} not read: ${error instanceof Error ? error.message : String(error)}`)
          },
        })
        for (const channel of await history.backfill()) {
          write(`loopclaw-knowledge: Slack history of ${channel.channelId}: ${String(channel.read)} messages read${channel.truncated ? ` (only the newest ${String(slack.historyMessages)})` : ''}`)
        }
      } catch (error) {
        write(`loopclaw-knowledge: Slack history not read: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    stop: async () => {
      history?.stop()
      chat?.close()
      await history?.settled()
      await notes?.stop()
    },
  }
}

/** The `pre_inbound` hook that hands a received mail, or a Slack channel message, to the scribe and lets it through. */
function feedHook(
  settings: KnowledgeFeedSettings,
  scribe: KnowledgeScribe,
  chat: KnowledgeChatScribe | undefined,
  refused: (admission: ScribeAdmission, id: string) => void,
  write: (line: string) => void,
): GatewayHook {
  const slackChannels = new Set(settings.slack?.channels ?? [])
  return {
    name: 'loopclaw-knowledge-feeds',
    pre_inbound: ({ event }) => {
      try {
        if (settings.mail && (event.platform as string) === 'email') {
          const input = knowledgeMailInput(mailOf(event as EmailMessageEvent))
          refused(scribe.observe(input), input.conversationId)
        } else if (chat !== undefined && (event.platform as string) === 'slack' && event.channel.type !== 'dm') {
          const slack = (event as SlackMessageEvent).slack
          if (slackChannels.size === 0 || slackChannels.has(slack.channelId)) {
            chat.observe({ platform: 'slack', channelId: slack.channelId, messageId: slack.ts, author: slack.userId, postedAt: event.receivedAt, text: event.text })
          }
        }
      } catch (error) {
        // A message the scribe cannot take (no Message-ID) still reaches its own handler; the reason is one line.
        write(`loopclaw-knowledge: ${event.platform} message ${event.id} not read: ${error instanceof Error ? error.message : String(error)}`)
      }
      return undefined
    },
  }
}

/** The Bolt client of a started Slack adapter (`SlackAdapter.getApp()?.client`), or `undefined`. */
function slackClientOf(adapter: unknown): SlackHistoryClient | undefined {
  const getApp = (adapter as { getApp?: () => { client?: unknown } | undefined } | undefined)?.getApp
  if (typeof getApp !== 'function') return undefined
  const client = getApp.call(adapter)?.client as Partial<SlackHistoryClient> | undefined
  return typeof client?.conversations?.history === 'function' && typeof client.users?.conversations === 'function' ? (client as SlackHistoryClient) : undefined
}

function mailOf(event: EmailMessageEvent): Parameters<typeof knowledgeMailInput>[0] {
  const email = (event as Partial<EmailMessageEvent>).email
  const fromName = email?.fromName ?? event.sender.displayName
  return {
    messageId: email?.messageId ?? event.id,
    from: email?.fromAddress ?? event.sender.id,
    ...(fromName === undefined || fromName === '' ? {} : { fromName }),
    ...(email?.subject === undefined ? {} : { subject: email.subject }),
    receivedAt: event.receivedAt,
    text: event.text,
  }
}

function onOff(env: Readonly<Record<string, string | undefined>>, variable: string): boolean {
  const value = env[variable]
  if (value === undefined || value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError(`${variable} must be "on", "off" or unset, not "${value}"`, { variable })
}

function positiveInteger(env: Readonly<Record<string, string | undefined>>, variable: string, fallback: number): number {
  const raw = env[variable]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new LoopClawConfigError(`${variable} must be a positive integer, not "${raw}"`, { variable })
  }
  return value
}

