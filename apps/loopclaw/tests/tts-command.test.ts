/** `/tts` on a channel (OC-105): the spoken replies settings, answered by the voice module. */
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, GatewayHandler, MessageEvent, SendResult } from 'loopzero-gateway'
import { openSpokenReplies, type SpeechAttemptPlan, type SpeechPersona, type SpokenReplies, TTS_USAGE } from 'loopzero-host/chat-commands'
import type { SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { OWNER_ONLY_REPLY } from '../src/channels/owner-commands.js'
import {
  latestAnswer,
  NO_ANSWER_TO_SPEAK_REPLY,
  SPEECH_FAILED_REPLY,
  SPEECH_OFF_REPLY,
  SPEECH_SAVE_FAILED_REPLY,
  ttsArgument,
} from '../src/voice/tts-command.js'
import { VOICE_DISCLOSURE, type VoiceReplies, withVoiceReplies } from '../src/voice/voice-replies.js'
import { messageEvent, noStream, attachmentBytes } from './fakes.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

interface Sent {
  readonly text: string
  readonly audio: string | undefined
}

/** Speech that "speaks" a text as its own bytes, so a test reads back what was spoken. */
function fakeVoice(failing = false): VoiceReplies & { readonly spoken: string[] } {
  const spoken: string[] = []
  return {
    spoken,
    transcribe: async () => 'what is the weather',
    speak: async (text) => {
      if (failing) throw new TypeError('speech service down')
      spoken.push(text)
      return new TextEncoder().encode(`spoken:${text}`)
    },
  }
}

/** Speech over named providers that records each attempt; a provider in `failing` throws. */
function providerVoice(providers: readonly string[], failing: readonly string[] = []): VoiceReplies & { readonly attempts: SpeechAttemptPlan[]; readonly spoken: string[] } {
  const attempts: SpeechAttemptPlan[] = []
  const spoken: string[] = []
  return {
    attempts,
    spoken,
    providers,
    transcribe: async () => 'what is the weather',
    speak: async (text, attempt) => {
      attempts.push(attempt ?? { provider: providers[0]! })
      if (attempt !== undefined && failing.includes(attempt.provider)) throw new RangeError(`${attempt.provider} down`)
      spoken.push(text)
      return new TextEncoder().encode(`spoken:${text}`)
    },
  }
}

interface Setup {
  readonly personas?: readonly SpeechPersona[]
  readonly summarize?: (event: MessageEvent, prompt: string) => Promise<string>
  readonly voice?: VoiceReplies | undefined
  readonly replies?: SpokenReplies
  readonly conversation?: readonly SessionMessage[]
  readonly secrets?: readonly string[]
  readonly refuseAudio?: boolean
}

function setup(options: Setup = {}) {
  const voice = 'voice' in options ? options.voice : fakeVoice()
  const replies = options.replies ?? openSpokenReplies()
  const turns: MessageEvent[] = []
  // The reply handler stands in as a handler that answers every message with one line.
  const handler: GatewayHandler = async (event, ctx) => {
    turns.push(event)
    await ctx.reply(`answer to ${event.text}`)
  }
  const wrapped = withVoiceReplies(handler, voice, {
    replies,
    isOwner: (event) => event.sender.id === 'owner',
    ...(options.conversation === undefined ? {} : { conversation: async () => options.conversation! }),
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    ...(options.personas === undefined ? {} : { personas: options.personas }),
    ...(options.summarize === undefined ? {} : { summarize: options.summarize }),
  })
  const sent: Sent[] = []
  const send = async (event: MessageEvent): Promise<void> => {
    const ctx: GatewayContext = {
      stream: noStream,
      event,
      reply: async (text: string, opts?: Parameters<GatewayContext['reply']>[1]): Promise<SendResult> => {
        const audio = opts?.attachments?.[0]
        if (audio !== undefined && options.refuseAudio === true) {
          return { ok: false, error: { code: 'attachments_unsupported', message: 'no audio here' } }
        }
        sent.push({ text, audio: audio === undefined ? undefined : new TextDecoder().decode(attachmentBytes(audio)) })
        return { ok: true, messageId: 'm' }
      },
    }
    await wrapped(event, ctx)
  }
  const call = (text: string, sender = 'owner'): Promise<void> => send(messageEvent('telegram', text, sender))
  const voiceNote = (sender = 'owner'): Promise<void> =>
    send({ ...messageEvent('telegram', '', sender), audio: { read: async () => new Uint8Array([1]), mediaType: 'audio/ogg' } } as MessageEvent)
  return { call, voiceNote, sent, turns, replies }
}

describe('/tts status', () => {
  it('says that only answers to voice notes are spoken before anyone changed it', async () => {
    const t = setup()

    await t.call('/tts')

    expect(t.sent[0]!.text).toBe(
      'Spoken replies here: answers to voice notes are spoken, the rest are text (the default).\nProvider: auto. Persona: none. Limit: 1500 characters, longer answers summarized.\nNo reply was spoken in this chat since the start.',
    )
    expect(t.turns).toEqual([])
  })

  it('says speech is not set up where the voice credentials are missing', async () => {
    const t = setup({ voice: undefined })

    await t.call('/tts status')

    expect(t.sent[0]!.text).toContain(SPEECH_OFF_REPLY)
  })

  it('reports a spoken reply that went out as text, and why, never the text', async () => {
    const t = setup({ voice: fakeVoice(true) })
    await t.call('/tts chat on')
    await t.call('hello')

    await t.call('/tts status')

    expect(t.sent[1]).toEqual({ text: 'answer to hello', audio: undefined })
    expect(t.sent[2]!.text).toMatch(/Last spoken reply: sent as text at \S+ \(speech failed: TypeError\)\.$/)
  })
})

describe('/tts on, off and inbound', () => {
  it('lets an owner speak every answer, after which a text message gets one audio reply', async () => {
    const t = setup()

    await t.call('/tts on')
    await t.call('hello')

    expect(t.sent[0]!.text).toBe('Spoken replies for every chat without its own setting: every answer is spoken.')
    expect(t.sent[1]).toEqual({ text: VOICE_DISCLOSURE, audio: 'spoken:answer to hello' })
    expect(t.sent).toHaveLength(2)
  })

  it('answers a voice note in text once an owner turned speech off', async () => {
    const t = setup()

    await t.call('/tts off')
    await t.voiceNote()

    expect(t.turns.at(-1)!.text).toBe('what is the weather')
    expect(t.sent[1]).toEqual({ text: 'answer to what is the weather', audio: undefined })
  })

  it('speaks the answer to a voice note by default and leaves a text message in text', async () => {
    const t = setup()

    await t.voiceNote()
    await t.call('hello')

    expect(t.sent[0]).toEqual({ text: VOICE_DISCLOSURE, audio: 'spoken:answer to what is the weather' })
    expect(t.sent[1]).toEqual({ text: 'answer to hello', audio: undefined })
  })

  it('answers anyone but an owner who changes every chat with the owner-only line, changing nothing', async () => {
    const t = setup()

    await t.call('/tts on', 'guest')

    expect(t.sent).toEqual([{ text: OWNER_ONLY_REPLY, audio: undefined }])
    expect(t.replies.modeFor('telegram:telegram-channel-guest').mode).toBe('inbound')
  })

  it('tells the sender when the setting could not be saved, then passes the error on', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-tts-'))
    roots.push(root)
    const replies = openSpokenReplies({ file: join(root, 'tts.json') })
    chmodSync(root, 0o500)
    const t = setup({ replies })

    await expect(t.call('/tts on')).rejects.toThrow()

    expect(t.sent).toEqual([{ text: SPEECH_SAVE_FAILED_REPLY, audio: undefined }])
    expect(replies.modeFor('telegram:telegram-channel-owner').mode).toBe('inbound')
  })
})

describe('/tts chat', () => {
  it("lets any sender speak every answer in their chat alone, leaving the other chats' answers in text", async () => {
    const t = setup()

    await t.call('/tts chat on', 'guest')
    await t.call('hello', 'guest')
    await t.call('hello', 'other')

    expect(t.sent[0]!.text).toBe('In this chat every answer is spoken.')
    expect(t.sent[1]).toEqual({ text: VOICE_DISCLOSURE, audio: 'spoken:answer to hello' })
    expect(t.sent[2]).toEqual({ text: 'answer to hello', audio: undefined })
  })

  it('goes back to the setting for every chat with default', async () => {
    const t = setup()
    await t.call('/tts chat off')

    await t.call('/tts chat default')

    expect(t.sent[1]!.text).toBe(
      'This chat follows the setting for every chat again: answers to voice notes are spoken, the rest are text.',
    )
  })

  it('answers a command in text even where every answer is spoken', async () => {
    const t = setup()
    await t.call('/tts chat on')

    await t.call('/status')

    expect(t.sent[1]).toEqual({ text: 'answer to /status', audio: undefined })
  })
})

describe('/tts audio and latest', () => {
  it('speaks a text once without turning speech on', async () => {
    const t = setup()

    await t.call('/tts audio Good morning, Lisbon')
    await t.call('hello')

    expect(t.sent[0]).toEqual({ text: VOICE_DISCLOSURE, audio: 'spoken:Good morning, Lisbon' })
    expect(t.sent[1]).toEqual({ text: 'answer to hello', audio: undefined })
    expect(t.turns.map((event) => event.text)).toEqual(['hello'])
  })

  it('speaks the last answer of the conversation, with configured values masked', async () => {
    const t = setup({
      secrets: ['QUOKKA'],
      conversation: [
        { role: 'user', text: 'the codeword?' },
        { role: 'assistant', text: 'It is QUOKKA.' },
        { role: 'user', text: 'thanks' },
      ],
    })

    await t.call('/tts latest')

    expect(t.sent).toEqual([{ text: VOICE_DISCLOSURE, audio: 'spoken:It is [redacted].' }])
  })

  it('says there is nothing to speak in a conversation with no answer', async () => {
    const t = setup({ conversation: [{ role: 'user', text: 'hi' }] })

    await t.call('/tts latest')

    expect(t.sent).toEqual([{ text: NO_ANSWER_TO_SPEAK_REPLY, audio: undefined }])
  })

  it('says speech is not set up instead of speaking where the credentials are missing', async () => {
    const t = setup({ voice: undefined })

    await t.call('/tts audio hello')

    expect(t.sent).toEqual([{ text: SPEECH_OFF_REPLY, audio: undefined }])
  })

  it('tells the sender when the platform refused the audio, then passes the refusal on', async () => {
    const t = setup({ refuseAudio: true })

    await expect(t.call('/tts audio hello')).rejects.toThrow('the spoken reply was not delivered (attachments_unsupported)')

    expect(t.sent).toEqual([{ text: SPEECH_FAILED_REPLY, audio: undefined }])
  })
})

const LONG_ANSWER = 'The tide turns at noon and the harbor opens at dawn. '.repeat(10).trim()

const NARRATOR: SpeechPersona = {
  id: 'narrator',
  label: 'Narrator',
  description: 'a calm reading voice',
  provider: 'openrouter',
  fallbackPolicy: 'provider-defaults',
  providers: { openrouter: { voice: 'af_heart' } },
}

describe('/tts limit and summary', () => {
  it('shows the limit and lets an owner set it, refusing one outside 100 to 4096', async () => {
    const t = setup()

    await t.call('/tts limit')
    await t.call('/tts limit 800')
    await t.call('/tts limit 50')

    expect(t.sent.map((sent) => sent.text)).toEqual([
      'Spoken text limit: 1500 characters.',
      'Spoken text limit: 800 characters.',
      'Limit must be between 100 and 4096 characters.',
    ])
    expect(t.replies.preferences().limit).toBe(800)
  })

  it('answers anyone but an owner who changes the limit with the owner-only line, changing nothing', async () => {
    const t = setup()

    await t.call('/tts limit 800', 'guest')
    await t.call('/tts summary off', 'guest')

    expect(t.sent.map((sent) => sent.text)).toEqual([OWNER_ONLY_REPLY, OWNER_ONLY_REPLY])
    expect(t.replies.preferences()).toEqual({ limit: 1500, summarize: true })
  })

  it('cuts a text over the limit with an ellipsis once summaries are off', async () => {
    const voice = fakeVoice()
    const t = setup({ voice })
    await t.call('/tts limit 100')
    await t.call('/tts summary off')

    await t.call(`/tts audio ${LONG_ANSWER}`)

    expect(voice.spoken).toHaveLength(1)
    expect(voice.spoken[0]!.length).toBeLessThanOrEqual(100)
    expect(voice.spoken[0]!.endsWith('...')).toBe(true)
  })

  it('speaks a summary of a text over the limit, asked aside with the limit in the prompt', async () => {
    const voice = fakeVoice()
    const prompts: string[] = []
    const t = setup({
      voice,
      summarize: async (_event, prompt) => {
        prompts.push(prompt)
        return 'The harbor opens at dawn.'
      },
    })
    await t.call('/tts limit 100')

    await t.call(`/tts audio ${LONG_ANSWER}`)

    expect(voice.spoken).toEqual(['The harbor opens at dawn.'])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('approximately 100 characters')
    expect(prompts[0]).toContain(LONG_ANSWER)
  })

  it('reports in the status that the last spoken reply was summarized, and by which provider', async () => {
    const t = setup({ voice: providerVoice(['openai']), summarize: async () => 'Short.' })
    await t.call('/tts limit 100')
    await t.call('/tts chat on')
    await t.call(LONG_ANSWER)

    await t.call('/tts status')

    expect(t.sent.at(-1)!.text).toMatch(/Last spoken reply: sent at \S+ by openai, summarized\.$/)
  })
})

describe('/tts provider', () => {
  it('lists every provider and whether it is set up, with what one that is not needs', async () => {
    const t = setup({ voice: providerVoice(['openai']) })

    await t.call('/tts provider')

    expect(t.sent[0]!.text).toBe(
      [
        'Speech providers (chosen: auto, in this order):',
        '- openai: set up',
        '- openrouter: not set up (needs LOOPCLAW_TTS_OPENROUTER=on and OPENROUTER_API_KEY)',
      ].join('\n'),
    )
  })

  it('speaks on the provider an owner chose first, and goes back to the order with auto', async () => {
    const voice = providerVoice(['openai', 'openrouter'])
    const t = setup({ voice })

    await t.call('/tts provider openrouter')
    await t.call('/tts audio hello')
    await t.call('/tts provider auto')
    await t.call('/tts audio again')

    expect(t.sent[0]!.text).toBe('Speech provider: openrouter.')
    expect(voice.attempts.map((attempt) => attempt.provider)).toEqual(['openrouter', 'openai'])
  })

  it('tries the next provider when one fails', async () => {
    const voice = providerVoice(['openai', 'openrouter'], ['openai'])
    const t = setup({ voice })

    await t.call('/tts audio hello')

    expect(voice.attempts.map((attempt) => attempt.provider)).toEqual(['openai', 'openrouter'])
    expect(t.sent[0]).toEqual({ text: VOICE_DISCLOSURE, audio: 'spoken:hello' })
  })

  it('refuses a provider LoopClaw does not know', async () => {
    const t = setup({ voice: providerVoice(['openai']) })

    await t.call('/tts provider elevenlabs')

    expect(t.sent[0]!.text).toBe('There is no speech provider "elevenlabs"; the providers are openai, openrouter.')
    expect(t.replies.preferences().provider).toBeUndefined()
  })
})

describe('/tts persona', () => {
  it('lists the personas with their label and description', async () => {
    const t = setup({ personas: [NARRATOR] })

    await t.call('/tts persona')

    expect(t.sent[0]!.text).toBe('Speech personas (chosen: none):\n- narrator (Narrator): a calm reading voice')
  })

  it("speaks with the persona's provider and voice once an owner chose it, and drops it with off", async () => {
    const voice = providerVoice(['openai', 'openrouter'])
    const t = setup({ voice, personas: [NARRATOR] })

    await t.call('/tts persona narrator')
    await t.call('/tts audio hello')
    await t.call('/tts persona off')
    await t.call('/tts audio again')

    expect(t.sent[0]!.text).toBe('Speech persona: narrator.')
    expect(voice.attempts).toEqual([{ provider: 'openrouter', voice: 'af_heart' }, { provider: 'openai' }])
  })

  it('refuses a persona that is not set up, naming the ones that are', async () => {
    const t = setup({ personas: [NARRATOR] })

    await t.call('/tts persona pirate')

    expect(t.sent[0]!.text).toBe('There is no speech persona "pirate"; the personas are narrator.')
    expect(t.replies.preferences().persona).toBeUndefined()
  })
})

describe('/tts arguments', () => {
  it.each(['loud', 'chat maybe', 'audio'])('gives the usage to %j', async (arg) => {
    const t = setup()

    await t.call(`/tts ${arg}`)

    expect(t.sent).toEqual([{ text: TTS_USAGE, audio: undefined }])
  })

  it('reads the command whatever its case and with a Telegram bot suffix, and nothing else', () => {
    expect(ttsArgument('/TTS on')).toBe('on')
    expect(ttsArgument('/tts@loopclaw_bot status')).toBe('status')
    expect(ttsArgument('/ttsx on')).toBeUndefined()
    expect(ttsArgument('please /tts on')).toBeUndefined()
  })

  it("is an ordinary message where the voice module has no speech settings", async () => {
    const turns: string[] = []
    const handler: GatewayHandler = async (event) => void turns.push(event.text)
    const event = messageEvent('telegram', '/tts on', 'owner')

    await withVoiceReplies(handler, fakeVoice())(event, { stream: noStream, event, reply: async () => ({ ok: true, messageId: 'm' }) })

    expect(turns).toEqual(['/tts on'])
  })
})

describe('latestAnswer', () => {
  it('reads the text parts of the newest answer, skipping a tool call', () => {
    const messages: SessionMessage[] = [
      { role: 'assistant', text: 'Earlier answer.' },
      { role: 'assistant', text: '[tool call] web_search', parts: [{ type: 'tool_use', id: 't', name: 'web_search', input: {} }] },
    ]

    expect(latestAnswer(messages)).toBe('Earlier answer.')
  })
})
