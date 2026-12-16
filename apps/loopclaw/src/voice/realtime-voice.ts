import type { TalkRealtimeVoice } from 'loopzero-host/talk'
import { createOpenAiRealtimeVoice, type OpenAiRealtimeVoiceOptions } from 'loopzero-sdk-tools/voice'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

export interface RealtimeTalkSettings {
  readonly model: string
  readonly apiKey: string
  readonly voice?: string
}

const VARIABLE = 'LOOPCLAW_TALK_REALTIME_MODEL'

/**
 * `LOOPCLAW_TALK_REALTIME_MODEL` (such as `gpt-realtime-2.1`) has one OpenAI model hear and speak, in
 * place of transcription, the turn and speech synthesis. It needs `LOOPCLAW_TALK_REALTIME_API_KEY` or
 * `OPENAI_API_KEY`.
 *
 * Refused with wake words: a realtime session has none, so an open microphone would reach the model
 * with nothing holding it back.
 */
export function readRealtimeTalk(env: Env, wakeWords: readonly string[]): RealtimeTalkSettings | undefined {
  const model = env[VARIABLE]?.trim() ?? ''
  if (model === '') return undefined
  if (wakeWords.length > 0) {
    throw new LoopClawConfigError(`${VARIABLE} cannot be used with LOOPCLAW_TALK_WAKE_WORDS: a realtime voice hears everything said`, {
      variable: VARIABLE,
    })
  }
  const apiKey = env.LOOPCLAW_TALK_REALTIME_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || ''
  if (apiKey === '') {
    throw new LoopClawConfigError(`${VARIABLE} needs LOOPCLAW_TALK_REALTIME_API_KEY or OPENAI_API_KEY`, {
      variable: 'LOOPCLAW_TALK_REALTIME_API_KEY',
    })
  }
  const voice = env.LOOPCLAW_TALK_REALTIME_VOICE?.trim() ?? ''
  return { model, apiKey, ...(voice === '' ? {} : { voice }) }
}

/** How long a turn the voice asked for may take before the voice is told it failed. */
const TURN_MS = 120_000

const INSTRUCTIONS = [
  'You are the voice of LoopClaw, a personal assistant.',
  'Answer greetings and small talk yourself, in one or two short sentences, in the language the person speaks.',
  'For anything else (facts, files, messages, reminders, the web, what was said before, any action) call ask_loopclaw with the whole request, then say its answer in your own words.',
  'Never claim to have done something ask_loopclaw did not report.',
].join(' ')

export type RealtimeVoiceFactory = (options: OpenAiRealtimeVoiceOptions) => TalkRealtimeVoice

/**
 * The voice of one chat. Its only tool runs a turn of that chat's agent: a realtime model calls tools
 * outside the agent's hooks, approvals and budget, so it is given none of the agent's own.
 */
export function createChatVoice(
  settings: RealtimeTalkSettings,
  ask: (request: string, signal: AbortSignal) => Promise<string>,
  open: RealtimeVoiceFactory = createOpenAiRealtimeVoice,
): TalkRealtimeVoice {
  return open({
    apiKey: settings.apiKey,
    model: settings.model,
    ...(settings.voice === undefined ? {} : { voice: settings.voice }),
    instructions: INSTRUCTIONS,
    turnDetection: 'manual',
    inputTranscription: { model: 'gpt-4o-mini-transcribe' },
    tools: [
      {
        name: 'ask_loopclaw',
        description: 'Hands a request to the assistant, which has the chat history, the tools and the memory, and returns its answer.',
        inputSchema: {
          type: 'object',
          properties: { request: { type: 'string', description: 'The whole request, in the words of the person.' } },
          required: ['request'],
          additionalProperties: false,
        },
        handler: async (input, context) => {
          const { request } = input as { readonly request?: unknown }
          if (typeof request !== 'string' || request.trim() === '') throw new Error('ask_loopclaw needs a request')
          const deadline = AbortSignal.timeout(TURN_MS)
          // The voice aborts its tools when the conversation ends.
          return ask(request, context?.signal === undefined ? deadline : AbortSignal.any([deadline, context.signal]))
        },
      },
    ],
  })
}
