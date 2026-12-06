/** OC-64: `image_generate` on an owner's direct message, and its picture carried by the reply. */
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, MessageEvent, OutboundAttachment, SendResult } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createReplyHandler, MEDIA_NOT_SENT_NOTE } from '../src/channels/reply-handler.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { ImageOutbox, readImageSettings } from '../src/tools/image-generation.js'
import { assistant, FakeAgent, finished, messageEvent, noStream } from './fakes.js'
import { advertisedTools, startModelStub } from './model-stub.js'

const servers: Server[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve))
})

const dir = (name: string): string => mkdtempSync(join(tmpdir(), `loopclaw-image-${name}-`))
/** The smallest PNG there is: one transparent pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

/** An `/images/generations` endpoint on loopback that records each request and answers with the PNG. */
async function imageEndpoint(): Promise<{ url: string; requests: { authorization: string | undefined; body: Record<string, unknown> }[] }> {
  const requests: { authorization: string | undefined; body: Record<string, unknown> }[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: Buffer) => (raw += chunk.toString()))
    request.on('end', () => {
      if (!(request.url ?? '').endsWith('/images/generations')) return void response.writeHead(404).end()
      requests.push({ authorization: request.headers.authorization, body: JSON.parse(raw) as Record<string, unknown> })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests }
}

describe('LOOPCLAW_IMAGE_MODEL', () => {
  it('is off when unset', () => {
    expect(readImageSettings({})).toBeUndefined()
    expect(readImageSettings({ LOOPCLAW_IMAGE_MODEL: '  ' })).toBeUndefined()
  })

  it('reads the provider, its endpoint and its key', () => {
    expect(readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openrouter/google/gemini-2.5-flash-image', OPENROUTER_API_KEY: 'k-or', LOOPZERO_API_KEY: 'k-lz' })).toEqual({
      model: 'google/gemini-2.5-flash-image',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'k-or',
    })
    expect(readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openrouter/x', LOOPZERO_API_KEY: 'k-lz' })?.apiKey).toBe('k-lz')
    expect(readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openai/gpt-image-1', OPENAI_API_KEY: 'k-oa' })).toEqual({ model: 'gpt-image-1', apiKey: 'k-oa' })
    expect(readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openai/gpt-image-1', OPENAI_API_KEY: 'k', LOOPCLAW_IMAGE_BASE_URL: 'http://gateway/v1' })?.baseUrl).toBe('http://gateway/v1')
  })

  it('refuses an unknown provider, a bare name and a missing key, naming the variable', () => {
    const shape = new LoopClawConfigError('LOOPCLAW_IMAGE_MODEL must be <provider>/<model>, with the provider one of openrouter, openai', { variable: 'LOOPCLAW_IMAGE_MODEL' })
    expect(() => readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'midjourney/v7' })).toThrow(shape)
    expect(() => readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'gpt-image-1' })).toThrow(shape)
    expect(() => readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openai/' })).toThrow(shape)
    expect(() => readImageSettings({ LOOPCLAW_IMAGE_MODEL: 'openai/gpt-image-1', OPENROUTER_API_KEY: 'k' })).toThrow(
      new LoopClawConfigError('LOOPCLAW_IMAGE_MODEL needs OPENAI_API_KEY for its provider', { variable: 'OPENAI_API_KEY' }),
    )
  })
})

describe('the image outbox', () => {
  it('hands a session its images once, and no other session any', () => {
    const outbox = new ImageOutbox()
    const image: OutboundAttachment = { kind: 'image', mediaType: 'image/png', data: PNG }
    outbox.add('a', image)
    expect(outbox.take('b')).toEqual([])
    expect(outbox.take('a')).toEqual([image])
    expect(outbox.take('a')).toEqual([])
  })
})

const dm = (sender: string): MessageEvent => ({ ...messageEvent('telegram', 'draw it', sender), channel: { type: 'dm', id: sender } }) as MessageEvent

/** One owner or stranger turn through the real SDK with the image endpoint on loopback. */
async function turn(sender: string, owners: string, imageUrl: string | undefined) {
  const model = await startModelStub([{ toolCalls: [{ name: 'image_generate', args: { prompt: 'a red circle' } }] }, { text: 'here it is' }])
  vi.stubEnv('OPENAI_API_BASE_URL', model.url)
  vi.stubEnv('HOME', dir('home'))
  const workspace = dir('ws')
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: dir('state'),
      LOOPCLAW_OWNERS: owners,
      ...(imageUrl === undefined ? {} : { LOOPCLAW_IMAGE_MODEL: 'openrouter/stub-image', LOOPCLAW_IMAGE_BASE_URL: imageUrl }),
    },
    write: () => undefined,
  })
  const event = dm(sender)
  await chat.withAgent(event, async (lease) => {
    await (await lease.agent.send('draw a red circle')).wait()
    lease.release()
  })
  const images = chat.images(event)
  await chat.sessions.disposeAll()
  await model.close()
  return { model, workspace, images, again: chat.images(event) }
}

// Each case uses its own sender: the SDK keeps an opened session by id.
describe('image_generate on a chat session', () => {
  it('draws for an owner in a direct message: the file is in the workspace and the image waits for the reply', async () => {
    const endpoint = await imageEndpoint()
    const t = await turn('641', 'telegram:641', endpoint.url)
    expect(advertisedTools(t.model.requests[0])).toContain('image_generate')
    expect(endpoint.requests).toEqual([{ authorization: 'Bearer sk-stub-key-0123456789', body: expect.objectContaining({ model: 'stub-image', prompt: 'a red circle' }) }])
    expect(readdirSync(join(t.workspace, 'images'))).toHaveLength(1)
    expect(t.images).toEqual([{ kind: 'image', mediaType: 'image/png', data: new Uint8Array(PNG) }])
    expect(t.again).toEqual([])
  })

  it('gives the tool to no one who is not an owner, and to no one without the setting', async () => {
    const endpoint = await imageEndpoint()
    const stranger = await turn('642', 'telegram:999', endpoint.url)
    const unset = await turn('643', 'telegram:643', undefined)
    expect(advertisedTools(stranger.model.requests[0])).not.toContain('image_generate')
    expect(advertisedTools(unset.model.requests[0])).not.toContain('image_generate')
    expect(endpoint.requests).toEqual([])
    expect(existsSync(join(stranger.workspace, 'images'))).toBe(false)
  })
})

function replying(images: OutboundAttachment[], answer: (attachments: unknown) => SendResult) {
  const agent = new FakeAgent({ frames: [assistant('here it is'), finished()] })
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> => work({ agent: agent as never, release: () => undefined }),
    images: () => images.splice(0),
  })
  const sent: { text: string; attachments: unknown }[] = []
  const event = messageEvent('telegram', 'draw it')
  const ctx: GatewayContext = {
    stream: noStream,
    event,
    reply: async (text, opts) => {
      sent.push({ text: String(text), attachments: opts?.attachments })
      return answer(opts?.attachments)
    },
  }
  return { run: () => handler(event, ctx), sent }
}

describe('a reply after an image was made', () => {
  const image: OutboundAttachment = { kind: 'image', mediaType: 'image/png', data: PNG }

  it('carries the image, once', async () => {
    const t = replying([image], () => ({ ok: true, messageId: 'm' }))
    await t.run()
    expect(t.sent).toEqual([{ text: 'here it is', attachments: [image] }])
  })

  it('goes again as a file, then as text saying where the picture is, on a platform that cannot send it', async () => {
    const t = replying([image], (attachments) =>
      attachments === undefined ? { ok: true, messageId: 'm' } : { ok: false, error: { code: 'attachments_unsupported', message: 'irc adapter cannot send attachments' } },
    )
    await t.run()
    expect(t.sent).toEqual([
      { text: 'here it is', attachments: [image] },
      { text: 'here it is', attachments: [{ kind: 'file', filename: 'image.png', mediaType: 'image/png', data: PNG }] },
      { text: `here it is\n\n${MEDIA_NOT_SENT_NOTE}`, attachments: undefined },
    ])
  })

  it('has no attachments field when no image was made', async () => {
    const t = replying([], () => ({ ok: true, messageId: 'm' }))
    await t.run()
    expect(t.sent).toEqual([{ text: 'here it is', attachments: undefined }])
  })
})
