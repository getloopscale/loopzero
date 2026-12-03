import { defineCommand, routeCommand } from 'loopzero-agents/commands'
import { maskSecrets } from 'loopzero-gateway'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import {
  parseTtsCommand,
  type SpeechPersona,
  type SpokenModeSource,
  type SpokenReplies,
  SpokenRepliesError,
  type SpokenReplyMode,
  type TtsCommand,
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
  /** The personas `/tts persona` chooses from (`LOOPCLAW_TTS_PERSONAS`). Default: none. */
  readonly personas?: readonly SpeechPersona[]
  /**
   * Answer a prompt with a model, apart from the conversation: what summarizes a text over the
   * `/tts limit`. Absent: such a text is cut instead.
   */
  readonly summarize?: (event: MessageEvent, prompt: string) => Promise<string>
}

/** How the last spoken reply of a chat went, for `/tts status`. */
export type SpeechAttempt =
  | {
      readonly at: Date
      readonly outcome: 'spoken'
      /** The provider that spoke it. */
      readonly provider?: string
      /** How it was fitted to the limit, when it was not spoken as it is. */
      readonly fitted?: string
    }
  | { readonly at: Date; readonly outcome: 'text'; readonly reason: string }

/** Speech made for one text: the audio, the provider that spoke it and how the text was fitted. */
export interface SpokenAudio {
  readonly audio: Uint8Array
  readonly provider: string | undefined
  /** How the text was fitted to the limit, when it was not spoken as it is. */
  readonly fitted?: string
}

/** What `/tts` needs from the voice module: the speech itself and the attempts it recorded. */
export interface SpeechPort {
  /** Absent without the voice credentials: speech is not set up. */
  readonly speak: ((text: string, event: MessageEvent) => Promise<SpokenAudio>) | undefined
  readonly lastAttempt: (chatKey: string) => SpeechAttempt | undefined
  /** Keep how a spoken reply of `chatKey` went, for `/tts status`. */
  readonly record: (chatKey: string, attempt: SpeechAttempt) => void
  /** The speech providers set up, in the order they are tried. */
  readonly providers: readonly string[]
}

/** The speech providers LoopClaw knows, in the order they are tried when no `/tts provider` is chosen. */
export const SPEECH_PROVIDERS = ['openai', 'openrouter'] as const

/** What each speech provider needs, for `/tts provider`. */
export const SPEECH_PROVIDER_NEEDS: Readonly<Record<(typeof SPEECH_PROVIDERS)[number], string>> = {
  openai: 'LOOPCLAW_VOICE_OPENAI_API_KEY',
  openrouter: 'LOOPCLAW_TTS_OPENROUTER=on and OPENROUTER_API_KEY',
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
  'Spoken replies are not set up: they need LOOPCLAW_VOICE_OPENAI_API_KEY or LOOPCLAW_TTS_OPENROUTER=on, and a Telegram bot (LOOPCLAW_TELEGRAM_TOKEN).'
export const SPEECH_FAILED_REPLY = 'I could not turn that into speech.'
export const SPEECH_SAVE_FAILED_REPLY = 'I could not save that speech setting; nothing changed.'
export const NO_ANSWER_TO_SPEAK_REPLY = 'There is no answer in this conversation to speak yet.'

/** The `/tts` line of `/help`. */
export const TTS_DESCRIPTION = {
  name: 'tts',
  usage: '/tts [status|on|off|inbound|chat on|off|default|audio <text>|latest|limit [n]|summary [on|off]|provider [id|auto]|persona [id|off]]',
  description: 'spoken replies: for every chat (on, off, inbound, limit, summary, provider, persona; owner only) or this chat alone',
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

/** The line that says how spoken texts are made: provider, persona, limit and summary. */
function preferencesLine(settings: SpeechSettings): string {
  const { limit, summarize, provider, persona } = settings.replies.preferences()
  return [
    `Provider: ${provider ?? 'auto'}.`,
    `Persona: ${persona ?? 'none'}.`,
    `Limit: ${String(limit)} characters, ${summarize ? 'longer answers summarized' : 'longer answers cut'}.`,
  ].join(' ')
}

function statusOf(settings: SpeechSettings, port: SpeechPort, event: MessageEvent): string {
  const key = speechChatKey(event)
  const { mode, source } = settings.replies.modeFor(key)
  const attempt = port.lastAttempt(key)
  const spokenDetail = (spoken: Extract<SpeechAttempt, { outcome: 'spoken' }>): string =>
    [spoken.provider === undefined ? '' : ` by ${spoken.provider}`, spoken.fitted === undefined ? '' : `, ${spoken.fitted}`].join('')
  return [
    `Spoken replies here: ${MODE_WORDS[mode]} (${SOURCE_WORDS[source]}).`,
    preferencesLine(settings),
    ...(port.speak === undefined ? [SPEECH_OFF_REPLY] : []),
    attempt === undefined
      ? 'No reply was spoken in this chat since the start.'
      : attempt.outcome === 'spoken'
        ? `Last spoken reply: sent at ${attempt.at.toISOString()}${spokenDetail(attempt)}.`
        : `Last spoken reply: sent as text at ${attempt.at.toISOString()} (${attempt.reason}).`,
  ].join('\n')
}

/** `/tts provider` with no id: every provider LoopClaw knows, and whether it is set up. */
function providersList(settings: SpeechSettings, port: SpeechPort): string {
  const chosen = settings.replies.preferences().provider
  return [
    `Speech providers (chosen: ${chosen ?? 'auto, in this order'}):`,
    ...SPEECH_PROVIDERS.map((id) =>
      port.providers.includes(id) ? `- ${id}: set up` : `- ${id}: not set up (needs ${SPEECH_PROVIDER_NEEDS[id]})`,
    ),
  ].join('\n')
}

/** `/tts persona` with no id: the personas of LOOPCLAW_TTS_PERSONAS. */
function personasList(settings: SpeechSettings): string {
  const personas = settings.personas ?? []
  if (personas.length === 0) return 'No speech persona is set up; define them in LOOPCLAW_TTS_PERSONAS.'
  const chosen = settings.replies.preferences().persona
  return [
    `Speech personas (chosen: ${chosen ?? 'none'}):`,
    ...personas.map((persona) =>
      [`- ${persona.id}`, persona.label === undefined ? '' : ` (${persona.label})`, persona.description === undefined ? '' : `: ${persona.description}`].join(''),
    ),
  ].join('\n')
}

/** What a preference command changes, or the reply that refuses it; `undefined` when it only shows. */
function preferenceChange(
  settings: SpeechSettings,
  port: SpeechPort,
  command: Extract<TtsCommand, { kind: 'limit' | 'summary' | 'provider' | 'persona' }>,
): { readonly change: Parameters<SpokenReplies['setPreferences']>[0]; readonly done: string } | { readonly reply: string } {
  const preferences = settings.replies.preferences()
  switch (command.kind) {
    case 'limit':
      return command.limit === undefined
        ? { reply: `Spoken text limit: ${String(preferences.limit)} characters.` }
        : { change: { limit: command.limit }, done: `Spoken text limit: ${String(command.limit)} characters.` }
    case 'summary':
      return command.summarize === undefined
        ? { reply: `Longer answers are ${preferences.summarize ? 'summarized' : 'cut'} to the limit.` }
        : { change: { summarize: command.summarize }, done: `Longer answers are ${command.summarize ? 'summarized' : 'cut'} to the limit.` }
    case 'provider': {
      if (command.choice === undefined) return { reply: providersList(settings, port) }
      const { provider } = command.choice
      if (provider !== undefined && !(SPEECH_PROVIDERS as readonly string[]).includes(provider)) {
        return { reply: `There is no speech provider "${provider}"; the providers are ${SPEECH_PROVIDERS.join(', ')}.` }
      }
      return {
        change: { provider },
        done: provider === undefined ? 'Speech provider: auto.' : `Speech provider: ${provider}${port.providers.includes(provider) ? '' : ' (not set up yet, so the others speak meanwhile)'}.`,
      }
    }
    case 'persona': {
      if (command.choice === undefined) return { reply: personasList(settings) }
      const { persona } = command.choice
      if (persona !== undefined && !(settings.personas ?? []).some((entry) => entry.id === persona)) {
        const known = (settings.personas ?? []).map((entry) => entry.id)
        return { reply: `There is no speech persona "${persona}"; ${known.length === 0 ? 'none is set up in LOOPCLAW_TTS_PERSONAS' : `the personas are ${known.join(', ')}`}.` }
      }
      return { change: { persona }, done: persona === undefined ? 'Speech persona: none.' : `Speech persona: ${persona}.` }
    }
  }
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
 * status and the preferences, set this chat's override and ask for one spoken text; only an owner
 * changes the mode of every chat and the limit, summary, provider and persona every chat speaks with. A setting that could not be saved, or speech that failed, is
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
    if (error instanceof SpokenRepliesError && error.code === 'invalid_limit') return say(error.message)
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
    let spoken: SpokenAudio
    try {
      spoken = await port.speak(maskSecrets(text, settings.secrets ?? []), event)
    } catch (error) {
      await say(SPEECH_FAILED_REPLY)
      throw error
    }
    const sent = await ctx.reply(VOICE_DISCLOSURE, { attachments: [{ kind: 'audio', mediaType: 'audio/mpeg', data: spoken.audio, filename: 'reply.mp3' }] })
    if (!sent.ok) {
      await say(SPEECH_FAILED_REPLY)
      throw new SpokenReplyDeliveryError(event.platform, sent.error?.code ?? 'unknown')
    }
    port.record(key, {
      at: new Date(),
      outcome: 'spoken',
      ...(spoken.provider === undefined ? {} : { provider: spoken.provider }),
      ...(spoken.fitted === undefined ? {} : { fitted: spoken.fitted }),
    })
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
    case 'limit':
    case 'summary':
    case 'provider':
    case 'persona': {
      const outcome = preferenceChange(settings, port, command)
      if ('reply' in outcome) return say(outcome.reply)
      if (!settings.isOwner(event)) return say(OWNER_ONLY_REPLY)
      return saved(() => settings.replies.setPreferences(outcome.change), () => outcome.done)
    }
    case 'audio':
      return speakOnce(command.text)
    case 'latest': {
      if (settings.conversation === undefined) return say(NO_ANSWER_TO_SPEAK_REPLY)
      const answer = latestAnswer(await settings.conversation(event))
      return answer === undefined ? say(NO_ANSWER_TO_SPEAK_REPLY) : speakOnce(answer)
    }
  }
}
