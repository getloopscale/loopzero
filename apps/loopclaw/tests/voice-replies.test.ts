import { afterEach, describe, expect, it, vi } from 'vitest'
import { GatewayRunner } from 'loopzero-gateway'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import { slackChannel } from 'loopzero-gateway-slack'
import { parseInbound, telegramChannel } from 'loopzero-gateway-telegram'
import { composeLoopClaw } from '../src/composition.js'
import { fakeBuilders, noAgent, WORKSPACE } from './composition-fixtures.js'
import { processSecrets } from '../src/secrets.js'
import { channelHooks } from '../src/channel-hooks.js'
import { parseAuthorizationPolicy } from '../src/authorization/policy.js'
import { createReplyHandler } from '../src/channels/reply-handler.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import {
  configuredVoiceReplies,
  readSpeechPersonas,
  SpeechRequestError,
  UnsupportedSpeechVoiceError,
  VOICE_DISCLOSURE,
  VOICE_FAILED,
  withVoiceReplies,
} from '../src/voice/voice-replies.js'
import { FakeAdapter, FakeAgent, assistant, finished, messageEvent, waitFor, noStream, attachmentBytes } from './fakes.js'

const env = { LOOPCLAW_VOICE_OPENAI_API_KEY: 'audio-secret', LOOPCLAW_TELEGRAM_TOKEN: 'telegram-secret' }
function note(sender = 1, bytes: Uint8Array = new TextEncoder().encode('OggS'), size?: number): MessageEvent {
  const event = parseInbound({ message: {
    message_id: sender + 2, date: 10, from: { id: sender }, chat: { id: 42, type: 'private' },
    voice: { file_id: 'voice-id', mime_type: 'audio/ogg' },
  } })
  if (!event) throw new Error('fixture did not parse')
  return { ...event, audio: { read: vi.fn(async () => bytes), ...(size === undefined ? {} : { size }), mediaType: 'audio/ogg', durationSeconds: 1 } }
}
function context(event: MessageEvent): GatewayContext {
  return { stream: noStream, event, reply: vi.fn(async () => ({ ok: true })) }
}
/** A Telegram-like adapter that accepts audio attachments, which the plain fake refuses. */
class AudioAdapter extends FakeAdapter {
  override readonly supportsAttachments = true
  protected override readonly attachmentKinds = ['audio' as const]
}
function network() {
  return vi.fn<typeof fetch>(async (url) => {
    const path = String(url)
    if (path.endsWith('/transcriptions')) return Response.json({ text: 'hello from voice' })
    if (path.endsWith('/speech')) return new Response('OggS-reply')
    throw new Error(`unexpected request ${path}`)
  })
}

describe('voice note replies', () => {
  it('runs a parsed Telegram note through authorization, session, masking and audio delivery offline', async () => {
    const request = network()
    const agent = new FakeAgent({ frames: [assistant('Hello audio-secret'), finished()] })
    const release = vi.fn()
    const handler = createReplyHandler({
      reset: async () => undefined, secrets: ['audio-secret'],
      withAgent: async (_event, work) => work({ agent, release }),
    })
    const adapter = new AudioAdapter('telegram')
    const runner = new GatewayRunner({ adapters: [adapter],
      handler: withVoiceReplies(handler, configuredVoiceReplies(env, request)),
      hooks: channelHooks({ policy: parseAuthorizationPolicy({ LOOPCLAW_OWNERS: 'telegram:1', LOOPCLAW_DM_POLICY: 'allowlist' }), write: () => undefined }),
    })
    await runner.start()
    try {
      await adapter.deliver(note(2))
      await waitFor(() => adapter.sent.length === 1, 1000, 'denied sender reply')
      adapter.sent.length = 0
      expect(request).not.toHaveBeenCalled()
      await adapter.deliver(note())
      await waitFor(() => release.mock.calls.length === 1, 1000, 'voice turn completion')
      expect(agent.sent).toEqual(['hello from voice'])
      expect(release).toHaveBeenCalledOnce()
      expect(request).toHaveBeenCalledTimes(2)
      const speech = request.mock.calls[1]?.[1]
      expect(JSON.parse(String(speech?.body))).toEqual({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: 'Hello [redacted]', response_format: 'mp3' })
      expect(adapter.sent).toHaveLength(1)
      const sent = adapter.sent[0]!
      expect(sent.text).toBe('AI-generated voice')
      expect(sent.attachments).toHaveLength(1)
      const [audio] = sent.attachments!
      expect(audio).toMatchObject({ kind: 'audio', mediaType: 'audio/mpeg' })
      expect(new TextDecoder().decode(attachmentBytes(audio!))).toBe('OggS-reply')
      const transcription = request.mock.calls[0]?.[1]?.body as FormData
      expect((transcription.get('file') as File).name).toBe('voice.ogg')
      expect(transcription.get('model')).toBe('gpt-4o-mini-transcribe')
      expect(await (transcription.get('file') as Blob).text()).toBe('OggS')
    } finally { await runner.stop() }
  })

  it('enables voice from the real composition environment and masks its audio key', async () => {
    const request = network()
    vi.stubGlobal('fetch', request)
    const agent = new FakeAgent({ frames: [assistant('audio-secret'), finished()] })
    const { adapters, builders } = fakeBuilders()
    const app = composeLoopClaw({
      env: { ...env, LOOPCLAW_WORKSPACE: WORKSPACE, LOOPCLAW_MODEL: 'offline-model',
        OPENROUTER_API_KEY: 'chat-secret', LOOPCLAW_OWNERS: 'telegram:1', LOOPCLAW_DM_POLICY: 'allowlist' },
      builders, agentFactory: noAgent, getOrCreate: async () => Object.assign(agent, { dispose: async () => undefined }), write: () => undefined,
    })
    try {
      await app.loop.ready
      await adapters.get('telegram')!.deliver(note())
      await waitFor(() => request.mock.calls.some(([url]) => String(url).endsWith('/speech')), 2000, 'composed speech request')
      expect(agent.sent).toEqual(['hello from voice'])
      expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body)).input).toBe('[redacted]')
    } finally {
      await app.loop.stopAll()
      await app.sessions.disposeAll()
      vi.unstubAllGlobals()
    }
  })

  it('transcribes a Slack voice clip, read by the published Slack adapter, with no Telegram configured', async () => {
    // A `file_share` message as Slack's Events API delivers it (api.slack.com/events/message/file_share),
    // carrying an audio clip recorded in the Slack client.
    const body = {
      event: {
        type: 'message', subtype: 'file_share', channel: 'D0SLACKDM', channel_type: 'im', user: 'U0OWNER', text: '', ts: '1733400000.000100',
        files: [{ id: 'F0CLIP', name: 'audio_message.m4a', mimetype: 'audio/mp4', size: 4, duration_ms: 1200,
          url_private_download: 'https://files.slack.com/files-pri/T0-F0CLIP/download/audio_message.m4a' }],
      },
      team_id: 'T0',
    }
    const request = vi.fn<typeof fetch>(async (url) => {
      const path = String(url)
      if (path.startsWith('https://files.slack.com/')) return new Response(new TextEncoder().encode('clip'))
      if (path.endsWith('/transcriptions')) return Response.json({ text: 'hello from slack' })
      if (path.endsWith('/speech')) return new Response('OggS-reply')
      throw new Error(`unexpected request ${path}`)
    })
    vi.stubGlobal('fetch', request)
    // The published adapter, never connected: it turns the body into the event, audio deferred.
    const slack = slackChannel.create({ botToken: 'xoxb-slack-secret', appToken: 'xapp-slack-secret' }) as unknown as {
      onInbound(handler: (event: MessageEvent) => Promise<void>): () => void
      handleMessage(args: { body: unknown }): Promise<void>
    }
    let parsed: MessageEvent | undefined
    slack.onInbound(async (event) => {
      parsed = event
    })
    await slack.handleMessage({ body })
    expect(parsed?.audio).toBeDefined()

    const agent = new FakeAgent({ frames: [assistant('heard you'), finished()] })
    const { adapters, builders } = fakeBuilders()
    const app = composeLoopClaw({
      env: { LOOPCLAW_VOICE_OPENAI_API_KEY: 'audio-secret', LOOPCLAW_SLACK_BOT_TOKEN: 'xoxb-slack-secret', LOOPCLAW_SLACK_APP_TOKEN: 'xapp-slack-secret',
        LOOPCLAW_WORKSPACE: WORKSPACE, LOOPCLAW_MODEL: 'offline-model', OPENROUTER_API_KEY: 'chat-secret',
        LOOPCLAW_OWNERS: 'slack:U0OWNER', LOOPCLAW_DM_POLICY: 'allowlist' },
      builders, agentFactory: noAgent, getOrCreate: async () => Object.assign(agent, { dispose: async () => undefined }), write: () => undefined,
    })
    try {
      await app.loop.ready
      await adapters.get('slack')!.deliver(parsed!)
      await waitFor(() => agent.sent.length > 0, 2000, 'the transcribed turn')
      expect(agent.sent).toEqual(['hello from slack'])
      const download = request.mock.calls.find(([url]) => String(url).startsWith('https://files.slack.com/'))
      expect(new Headers(download?.[1]?.headers).get('authorization')).toBe('Bearer xoxb-slack-secret')
    } finally {
      await app.loop.stopAll()
      await app.sessions.disposeAll()
      vi.unstubAllGlobals()
    }
  })

  it('includes the audio credential in process-wide secret masking', () => {
    expect(processSecrets({ env }, { controlToken: undefined, webchatToken: undefined }, { secrets: [] }))
      .toContain('audio-secret')
  })

  it('passes ordinary text through with voice disabled', async () => {
    const handler = vi.fn(async () => undefined)
    const event = messageEvent('telegram', 'hello')
    const ctx = context(event)
    await withVoiceReplies(handler, undefined)(event, ctx)
    expect(handler).toHaveBeenCalledWith(event, ctx)
  })

  it.each(['disabled', 'failure', 'empty'])('answers %s transcription without starting an agent', async (failure) => {
    const handler = vi.fn(async () => undefined)
    const event = note()
    const ctx = context(event)
    const voice = failure === 'disabled' ? undefined : {
      transcribe: async () => { if (failure === 'failure') throw new Error('credential'); return '  ' },
      speak: vi.fn(async () => new Uint8Array([1])),
    }
    await withVoiceReplies(handler, voice)(event, ctx)
    expect(handler).not.toHaveBeenCalled()
    expect(ctx.reply).toHaveBeenCalledWith(VOICE_FAILED)
  })

  it('falls back to the masked text when speech fails and preserves delivery failures', async () => {
    const event = note()
    const ctx = context(event)
    const voice = { transcribe: async () => 'hello', speak: vi.fn(async (): Promise<Uint8Array> => { throw new Error('secret') }) }
    const result = { ok: false, error: { code: 'refused', message: 'refused' } }
    ctx.reply = vi.fn(async () => result)
    const handler = vi.fn(async (_event, inner: GatewayContext) => {
      expect(await inner.reply('safe answer', { format: 'plain' })).toEqual(result)
    })
    await withVoiceReplies(handler, voice)(event, ctx)
    expect(ctx.reply).toHaveBeenCalledWith('safe answer', { format: 'plain' })
    expect(voice.speak).toHaveBeenCalledOnce()
  })

  it('hands the handler the trimmed transcript as text and sends the reply as one audio attachment', async () => {
    const event = note()
    const ctx = context(event)
    const handler = vi.fn(async (inner: MessageEvent, innerCtx: GatewayContext) => { expect(inner.text).toBe('hello from voice'); await innerCtx.reply('answer') })
    await withVoiceReplies(handler, configuredVoiceReplies(env, network()))(event, ctx)
    expect(handler).toHaveBeenCalledOnce()
    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith(VOICE_DISCLOSURE, {
      attachments: [{ kind: 'audio', mediaType: 'audio/mpeg', data: new TextEncoder().encode('OggS-reply'), filename: 'reply.mp3' }],
    })
  })

  describe('the published Telegram adapter', () => {
    const voiceCtx = (getFile: ReturnType<typeof vi.fn>) => ({
      chat: { id: 42, type: 'private' }, from: { id: 1 }, getFile,
      message: { message_id: 3, date: 10, chat: { id: 42, type: 'private' }, from: { id: 1 }, voice: { file_id: 'voice-id', mime_type: 'audio/ogg' } },
    })
    async function dispatch(ownerOnly: boolean, sender: number) {
      const getFile = vi.fn(async () => ({ file_path: 'voice/a.ogg' }))
      const download = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])))
      vi.stubGlobal('fetch', download)
      const adapter = telegramChannel.create({ token: '123:abc' }) as unknown as {
        onInbound(h: (e: MessageEvent) => Promise<void>): () => void
        handleInbound(ctx: unknown): Promise<void>
      }
      const order: string[] = []
      adapter.onInbound(async (event) => {
        order.push('hook')
        if (ownerOnly && sender !== 1) return
        order.push('read')
        const audio = (event as { audio?: { read(): Promise<Uint8Array> } }).audio
        expect(await audio?.read()).toEqual(new Uint8Array([1, 2, 3]))
      })
      const ctx = voiceCtx(getFile)
      ctx.from.id = sender
      await adapter.handleInbound(ctx)
      return { getFile, download, order }
    }

    it('reads no audio for a sender the hooks reject', async () => {
      const { getFile, download, order } = await dispatch(true, 2)
      expect(order).toEqual(['hook'])
      expect(getFile).not.toHaveBeenCalled()
      expect(download).not.toHaveBeenCalled()
    })

    it('reads the audio only after the hooks accept the sender', async () => {
      const { getFile, download, order } = await dispatch(true, 1)
      expect(order).toEqual(['hook', 'read'])
      expect(getFile).toHaveBeenCalledOnce()
      expect(download).toHaveBeenCalledOnce()
    })

    afterEach(() => { vi.unstubAllGlobals() })
  })

  it('turns voice on with an audio credential, on any platform', () => {
    expect(configuredVoiceReplies({})).toBeUndefined()
    expect(configuredVoiceReplies({ LOOPCLAW_TELEGRAM_TOKEN: 'telegram-secret' })).toBeUndefined()
    expect(configuredVoiceReplies({ LOOPCLAW_VOICE_OPENAI_API_KEY: 'key' })).toBeDefined()
  })

  it.each(['http', 'oversize-size', 'oversize-bytes', 'empty', 'transcription'])('rejects invalid %s input before a model turn', async (failure) => {
    const request = network()
    if (failure === 'http') request.mockResolvedValueOnce(new Response('', { status: 401 }))
    if (failure === 'transcription') request.mockResolvedValueOnce(Response.json({ text: null }))
    const event = note(1, failure === 'empty' ? new Uint8Array() : failure === 'oversize-bytes' ? new Uint8Array(21 * 1024 * 1024) : undefined, failure === 'oversize-size' ? 21 * 1024 * 1024 : undefined)
    const handler = vi.fn(async () => undefined)
    const ctx = context(event)
    await withVoiceReplies(handler, configuredVoiceReplies(env, request))(event, ctx)
    expect(handler).not.toHaveBeenCalled()
    expect(ctx.reply).toHaveBeenCalledWith(VOICE_FAILED)
  })

  it.each(['speech-http', 'speech-empty', 'upload-refused', 'upload-timeout'])('falls back without retrying on %s', async (failure) => {
    const normal = network()
    const request = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith('/speech')) {
        if (failure === 'speech-http') return new Response('', { status: 503 })
        if (failure === 'speech-empty') return new Response('')
      }
      return normal(url, init)
    })
    const event = note()
    const ctx = context(event)
    if (failure.startsWith('upload')) {
      ctx.reply = vi.fn(async (_text, opts) => {
        if (opts?.attachments === undefined) return { ok: true }
        if (failure === 'upload-timeout') throw new Error('timeout')
        return { ok: false, error: { code: 'platform_error', message: 'refused' } }
      })
    }
    const handler = async (_event: MessageEvent, inner: GatewayContext): Promise<void> => { await inner.reply('safe answer') }
    await withVoiceReplies(handler, configuredVoiceReplies(env, request))(event, ctx)
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/speech'))).toHaveLength(1)
    const calls = vi.mocked(ctx.reply).mock.calls
    expect(calls.filter(([, opts]) => opts?.attachments !== undefined)).toHaveLength(failure.startsWith('speech') ? 0 : 1)
    expect(calls.at(-1)).toEqual(['safe answer', undefined])
  })

  it('speaks over OpenRouter with LOOPCLAW_TTS_OPENROUTER=on, the voice and model of the attempt', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('mp3-bytes'))
    const voice = configuredVoiceReplies({ LOOPCLAW_TELEGRAM_TOKEN: 'telegram-secret', LOOPCLAW_TTS_OPENROUTER: 'on', OPENROUTER_API_KEY: 'router-secret' }, request)!

    const audio = await voice.speak('hello', { provider: 'openrouter', voice: 'am_adam', model: 'hexgrad/kokoro-82m' })

    expect(voice.providers).toEqual(['openrouter'])
    expect(new TextDecoder().decode(audio)).toBe('mp3-bytes')
    const [url, init] = request.mock.calls[0]!
    expect(String(url)).toBe('https://openrouter.ai/api/v1/audio/speech')
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'hexgrad/kokoro-82m', input: 'hello', voice: 'am_adam', response_format: 'mp3' })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer router-secret')
  })

  it('sets up both providers in order, OpenAI first, when both are configured', () => {
    const voice = configuredVoiceReplies({ ...env, LOOPCLAW_TTS_OPENROUTER: 'on', OPENROUTER_API_KEY: 'router-secret' })

    expect(voice?.providers).toEqual(['openai', 'openrouter'])
  })

  it('answers a voice note with the failure line where only OpenRouter speaks, since OpenAI transcribes', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('mp3-bytes'))
    const voice = configuredVoiceReplies({ LOOPCLAW_TELEGRAM_TOKEN: 'telegram-secret', LOOPCLAW_TTS_OPENROUTER: 'on', OPENROUTER_API_KEY: 'router-secret' }, request)
    const event = note()
    const ctx = context(event)
    const handler = vi.fn(async () => undefined)

    await withVoiceReplies(handler, voice)(event, ctx)

    expect(handler).not.toHaveBeenCalled()
    expect(ctx.reply).toHaveBeenCalledWith(VOICE_FAILED)
    expect(request).not.toHaveBeenCalled()
  })

  it('transcribes a voice note with Deepgram when LOOPCLAW_VOICE_DEEPGRAM_API_KEY is the only audio key', async () => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ metadata: { request_id: 'r1' }, results: { channels: [{ alternatives: [{ transcript: ' hello from deepgram ' }] }] } }),
    )
    const voice = configuredVoiceReplies({ LOOPCLAW_VOICE_DEEPGRAM_API_KEY: 'deepgram-secret' }, request)
    const event = note()
    const ctx = context(event)
    const handler = vi.fn(async (_event: MessageEvent, inner: GatewayContext) => { await inner.reply('answer in text') })

    await withVoiceReplies(handler, voice)(event, ctx)

    expect(voice?.providers).toEqual([])
    expect(handler.mock.calls[0]?.[0].text).toBe('hello from deepgram')
    const [url, init] = request.mock.calls[0]!
    expect(String(url)).toMatch(/^https:\/\/api\.deepgram\.com\/v1\/listen/)
    expect(new Headers(init?.headers).get('authorization')).toBe('Token deepgram-secret')
    // No speech provider is set up, so the answer goes out as text.
    expect(vi.mocked(ctx.reply).mock.calls.at(-1)).toEqual(['answer in text', undefined])
  })

  it('falls back to Deepgram when OpenAI fails to transcribe, and masks the Deepgram key', async () => {
    const request = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith('/transcriptions')) return new Response('', { status: 503 })
      if (String(url).includes('deepgram')) return Response.json({ results: { channels: [{ alternatives: [{ transcript: 'second provider' }] }] } })
      return new Response('mp3')
    })
    const both = { ...env, LOOPCLAW_VOICE_DEEPGRAM_API_KEY: 'deepgram-secret' }
    const voice = configuredVoiceReplies(both, request)!

    expect(await voice.transcribe(note().audio!)).toBe('second provider')
    expect(processSecrets({ env: both }, { controlToken: undefined, webchatToken: undefined }, { secrets: [] })).toContain('deepgram-secret')
  })

  it('refuses LOOPCLAW_TTS_OPENROUTER=on without OPENROUTER_API_KEY, and a value other than on or off', () => {
    expect(() => configuredVoiceReplies({ LOOPCLAW_TELEGRAM_TOKEN: 't', LOOPCLAW_TTS_OPENROUTER: 'on' })).toThrow(LoopClawConfigError)
    expect(() => configuredVoiceReplies({ LOOPCLAW_TELEGRAM_TOKEN: 't', LOOPCLAW_TTS_OPENROUTER: 'yes' })).toThrow(/must be on or off/)
  })

  it('reports an OpenRouter failure by its status, and an OpenAI voice OpenAI does not have before any request', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('denied', { status: 402 }))
    const voice = configuredVoiceReplies({ ...env, LOOPCLAW_TTS_OPENROUTER: 'on', OPENROUTER_API_KEY: 'router-secret' }, request)!

    await expect(voice.speak('hello', { provider: 'openrouter' })).rejects.toBeInstanceOf(SpeechRequestError)
    await expect(voice.speak('hello', { provider: 'openai', voice: 'af_heart' })).rejects.toBeInstanceOf(UnsupportedSpeechVoiceError)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('reads speech personas from LOOPCLAW_TTS_PERSONAS and refuses a malformed value at start', () => {
    expect(readSpeechPersonas({})).toEqual([])
    expect(readSpeechPersonas({ LOOPCLAW_TTS_PERSONAS: '{"narrator":{"provider":"openai","providers":{"openai":{"voice":"onyx"}}}}' })).toEqual([
      { id: 'narrator', provider: 'openai', providers: { openai: { voice: 'onyx' } } },
    ])
    expect(() => readSpeechPersonas({ LOOPCLAW_TTS_PERSONAS: '{"narrator":{"fallbackPolicy":"maybe"}}' })).toThrow(LoopClawConfigError)
  })

  it('does not send an overlong answer to TTS', async () => {
    const request = network()
    await expect(configuredVoiceReplies(env, request)!.speak('a'.repeat(4097))).rejects.toThrow('too long')
    expect(request).not.toHaveBeenCalled()
  })
})
