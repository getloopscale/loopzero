/** `/tts` on a channel (OC-105): the spoken replies settings, answered by the voice module. */
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, GatewayHandler, MessageEvent, SendResult } from 'loopzero-gateway'
import { openSpokenReplies, type SpokenReplies, TTS_USAGE } from 'loopzero-host/chat-commands'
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
import { messageEvent } from './fakes.js'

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

interface Setup {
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
  })
  const sent: Sent[] = []
  const send = async (event: MessageEvent): Promise<void> => {
    const ctx: GatewayContext = {
      event,
      reply: async (text: string, opts?: Parameters<GatewayContext['reply']>[1]): Promise<SendResult> => {
        const audio = opts?.attachments?.[0]
        if (audio !== undefined && options.refuseAudio === true) {
          return { ok: false, error: { code: 'attachments_unsupported', message: 'no audio here' } }
        }
        sent.push({ text, audio: audio === undefined ? undefined : new TextDecoder().decode(audio.data) })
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
      'Spoken replies here: answers to voice notes are spoken, the rest are text (the default).\nNo reply was spoken in this chat since the start.',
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

    await withVoiceReplies(handler, fakeVoice())(event, { event, reply: async () => ({ ok: true, messageId: 'm' }) })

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
