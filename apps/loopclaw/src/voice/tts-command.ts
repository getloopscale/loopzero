import { defineCommand, routeCommand } from 'loopzero-agents/commands'
import { maskSecrets } from 'loopzero-gateway'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import {
  parseTtsCommand,
  type SpokenModeSource,
  type SpokenReplies,
  SpokenRepliesError,
  type SpokenReplyMode,
  TTS_USAGE,
} from 'loopzero-host/chat-commands'
import type { SessionMessage } from 'loopzero-sdk'

import { OWNER_ONLY_REPLY } from '../channels/owner-commands.js'

/** `/tts` (OC-105): what a chat's spoken replies are and who may change them. */
export interface SpeechSettings {
  readonly replies: SpokenReplies
  /** Who may change the instance-wide mode (`/tts on|off|inbound`): an owner in a direct message. */
  readonly isOwner: (event: MessageEvent) => boolean
  /** The conversation of the message, for `/tts latest`; absent, `latest` says it cannot. */
  readonly conversation?: (event: MessageEvent) => Promise<readonly SessionMessage[]>
  /** Values no spoken text may carry. */
  readonly secrets?: readonly string[]
}

/** How the last spoken reply of a chat went, for `/tts status`. */
export type SpeechAttempt =
  | { readonly at: Date; readonly outcome: 'spoken' }
  | { readonly at: Date; readonly outcome: 'text'; readonly reason: string }

/** What `/tts` needs from the voice module: the speech itself and the attempts it recorded. */
export interface SpeechPort {
  /** Absent without the voice credentials: speech is not set up. */
  readonly speak: ((text: string) => Promise<Uint8Array>) | undefined
  readonly lastAttempt: (chatKey: string) => SpeechAttempt | undefined
}

/** A spoken text the platform refused to deliver. Carries the code, never the text. */
export class SpokenReplyDeliveryError extends Error {
  constructor(
    readonly platform: string,
    readonly code: string,
  ) {
    super(`${platform}: the spoken reply was not delivered (${code})`)
    this.name = 'SpokenReplyDeliveryError'
  }
}

/** The caption of a spoken reply; the answer text itself is not sent beside the audio. */
export const VOICE_DISCLOSURE = 'AI-generated voice'

/** What a sender is told where speech is not set up. */
export const SPEECH_OFF_REPLY =
  'Spoken replies are not set up: they need LOOPCLAW_VOICE_OPENAI_API_KEY and a Telegram bot (LOOPCLAW_TELEGRAM_TOKEN).'
export const SPEECH_FAILED_REPLY = 'I could not turn that into speech.'
export const SPEECH_SAVE_FAILED_REPLY = 'I could not save that speech setting; nothing changed.'
export const NO_ANSWER_TO_SPEAK_REPLY = 'There is no answer in this conversation to speak yet.'

/** The `/tts` line of `/help`. */
export const TTS_DESCRIPTION = {
  name: 'tts',
  usage: '/tts [status|on|off|inbound|chat on|off|default|audio <text>|latest]',
  description: 'spoken replies: for every chat (on, off, inbound; owner only) or this chat alone',
} as const

/** The key spoken replies are kept by: one chat of one platform. */
export const speechChatKey = (event: MessageEvent): string => `${event.platform}:${event.channel.id}`

const TTS_COMMAND = [defineCommand({ name: 'tts', description: TTS_DESCRIPTION.description, arg: 'optional' })]

/** The argument of `text` when it is a `/tts` command; `undefined` for anything else. */
export function ttsArgument(text: string): string | undefined {
  const routed = routeCommand(text.trim(), TTS_COMMAND, { caseInsensitive: true, stripBotSuffix: true, anyWhitespace: true })
  return routed.kind === 'command' ? routed.arg : undefined
}

const MODE_WORDS: Readonly<Record<SpokenReplyMode, string>> = {
  always: 'every answer is spoken',
  inbound: 'answers to voice notes are spoken, the rest are text',
  off: 'every answer is text',
}

const SOURCE_WORDS: Readonly<Record<SpokenModeSource, string>> = {
  chat: 'set for this chat',
  default: 'the setting for every chat',
  initial: 'the default',
}

function statusOf(settings: SpeechSettings, port: SpeechPort, event: MessageEvent): string {
  const key = speechChatKey(event)
  const { mode, source } = settings.replies.modeFor(key)
  const attempt = port.lastAttempt(key)
  return [
    `Spoken replies here: ${MODE_WORDS[mode]} (${SOURCE_WORDS[source]}).`,
    ...(port.speak === undefined ? [SPEECH_OFF_REPLY] : []),
    attempt === undefined
      ? 'No reply was spoken in this chat since the start.'
      : attempt.outcome === 'spoken'
        ? `Last spoken reply: sent at ${attempt.at.toISOString()}.`
        : `Last spoken reply: sent as text at ${attempt.at.toISOString()} (${attempt.reason}).`,
  ].join('\n')
}

/** The newest answer of the conversation as it reads: its text parts, never a tool call's marker. */
export function latestAnswer(messages: readonly SessionMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.role !== 'assistant') continue
    const text = message.parts === undefined
      ? message.text
      : message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
    if (text.trim() !== '') return text.trim()
  }
  return undefined
}

/**
 * Answer one `/tts` command, OpenClaw's syntax. Any sender who reached the handler may read the
 * status, set this chat's override and ask for one spoken text; only an owner in a direct message
 * changes the mode of every chat. A setting that could not be saved, or speech that failed, is
 * told to the sender and then thrown, so the runner reports it.
 */
export async function answerTts(
  settings: SpeechSettings,
  port: SpeechPort,
  event: MessageEvent,
  ctx: GatewayContext,
  arg: string,
): Promise<void> {
  const say = async (text: string): Promise<void> => {
    await ctx.reply(text, { format: 'plain' })
  }
  let command
  try {
    command = parseTtsCommand(arg)
  } catch (error) {
    if (error instanceof SpokenRepliesError && error.code === 'usage') return say(TTS_USAGE)
    throw error
  }
  const key = speechChatKey(event)
  const saved = async (change: () => Promise<unknown>, done: () => string): Promise<void> => {
    try {
      await change()
    } catch (error) {
      await say(SPEECH_SAVE_FAILED_REPLY)
      throw error
    }
    await say(port.speak === undefined ? `${done()}\n${SPEECH_OFF_REPLY}` : done())
  }
  const speakOnce = async (text: string): Promise<void> => {
    if (port.speak === undefined) return say(SPEECH_OFF_REPLY)
    let data: Uint8Array
    try {
      data = await port.speak(maskSecrets(text, settings.secrets ?? []))
    } catch (error) {
      await say(SPEECH_FAILED_REPLY)
      throw error
    }
    const sent = await ctx.reply(VOICE_DISCLOSURE, { attachments: [{ kind: 'audio', mediaType: 'audio/mpeg', data, filename: 'reply.mp3' }] })
    if (!sent.ok) {
      await say(SPEECH_FAILED_REPLY)
      throw new SpokenReplyDeliveryError(event.platform, sent.error?.code ?? 'unknown')
    }
  }
  switch (command.kind) {
    case 'help':
      return say(TTS_USAGE)
    case 'status':
      return say(statusOf(settings, port, event))
    case 'default':
      if (!settings.isOwner(event)) return say(OWNER_ONLY_REPLY)
      return saved(
        () => settings.replies.setDefault(command.mode),
        () => `Spoken replies for every chat without its own setting: ${MODE_WORDS[command.mode]}.`,
      )
    case 'chat':
      return saved(
        () => settings.replies.setChat(key, command.override),
        () =>
          command.override === undefined
            ? `This chat follows the setting for every chat again: ${MODE_WORDS[settings.replies.modeFor(key).mode]}.`
            : `In this chat ${MODE_WORDS[command.override === 'on' ? 'always' : 'off']}.`,
      )
    case 'audio':
      return speakOnce(command.text)
    case 'latest': {
      if (settings.conversation === undefined) return say(NO_ANSWER_TO_SPEAK_REPLY)
      const answer = latestAnswer(await settings.conversation(event))
      return answer === undefined ? say(NO_ANSWER_TO_SPEAK_REPLY) : speakOnce(answer)
    }
  }
}
