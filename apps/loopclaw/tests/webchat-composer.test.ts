import { describe, expect, it } from 'vitest'

import { asWebchatOwner } from '../src/webchat/chat-id.js'
import {
  composedMessage,
  ComposerError,
  currentComposer,
  pickableModels,
  readComposer,
  withComposer,
} from '../src/webchat/composer.js'

/**
 * The WebChat composer's controls (getloopscale/loopzero#56): attachments, a model picker and an
 * effort level travel with a chat post. On 2026-12-09 the composer took plain text only.
 */

const MODELS = ['openrouter/a', 'openrouter/b']
const b64 = (text: string): string => Buffer.from(text).toString('base64')
const PNG = 'iVBORw0KGgo='

describe('reading the composer of a chat post', () => {
  it('reads nothing when the post carries no composer', () => {
    expect(readComposer(undefined, MODELS)).toEqual({})
  })

  it('takes a model of the list and an effort', () => {
    expect(readComposer({ model: 'openrouter/b', effort: 'high' }, MODELS)).toEqual({
      model: 'openrouter/b',
      effort: 'high',
    })
  })

  it('refuses a model outside the list', () => {
    expect(() => readComposer({ model: 'openrouter/z' }, MODELS)).toThrow(ComposerError)
  })

  it('takes a text file and an image', () => {
    const read = readComposer(
      {
        attachments: [
          { name: 'notes.md', type: 'text/markdown', data: b64('# hi') },
          { name: 'p.png', type: 'image/png', data: PNG },
        ],
      },
      MODELS,
    )

    expect(read.attachments).toHaveLength(2)
  })

  it('refuses a file type it cannot hand the model', () => {
    expect(() =>
      readComposer(
        { attachments: [{ name: 'a.zip', type: 'application/zip', data: b64('x') }] },
        MODELS,
      ),
    ).toThrow(/application\/zip/)
  })

  it('takes a permission mode from an owner browser', () => {
    expect(asWebchatOwner(true, () => readComposer({ permission: 'full' }, MODELS))).toEqual({
      permission: 'full',
    })
  })

  it('refuses a permission mode from anyone else', () => {
    expect(() => readComposer({ permission: 'full' }, MODELS)).toThrow(/owner/)
  })

  it('refuses more than five files', () => {
    const many = Array.from({ length: 6 }, (_, index) => ({
      name: `${String(index)}.txt`,
      type: 'text/plain',
      data: b64('x'),
    }))
    expect(() => readComposer({ attachments: many }, MODELS)).toThrow(/five/)
  })
})

describe('the message a composer makes', () => {
  it('stays the plain text with no attachment', () => {
    expect(composedMessage('hello', {})).toBe('hello')
  })

  it('puts a text file in the message under its name', () => {
    const message = composedMessage(
      'summarize',
      readComposer(
        { attachments: [{ name: 'notes.md', type: 'text/markdown', data: b64('# token-71a') }] },
        MODELS,
      ),
    )

    expect(message).toEqual(expect.objectContaining({ text: expect.stringContaining('notes.md') }))
    expect(JSON.stringify(message)).toContain('# token-71a')
  })

  it('hands an image to the model as an image', () => {
    const message = composedMessage(
      'what is this',
      readComposer({ attachments: [{ name: 'p.png', type: 'image/png', data: PNG }] }, MODELS),
    )

    expect(message).toEqual({
      text: 'what is this',
      images: [{ data: PNG, mimeType: 'image/png' }],
    })
  })
})

describe('the models the picker offers', () => {
  it('lists the configured models of the main provider, main first, once each', () => {
    expect(
      pickableModels({
        LOOPCLAW_MODEL: 'openrouter/a',
        LOOPCLAW_MODEL_FALLBACK: 'openrouter/b,anthropic/c,openrouter/a',
        LOOPCLAW_FAST_MODEL: 'openrouter/d',
      }),
    ).toEqual(['openrouter/a', 'openrouter/b', 'openrouter/d'])
  })
})

describe('the composer route layer', () => {
  const post = (body: unknown) =>
    new Request('http://localhost/webchat/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('hands the post on without its composer, with the composer readable during the turn', async () => {
    let seen: { body?: unknown; composer?: unknown } = {}
    const handle = withComposer(
      async (request) => {
        seen = { body: await request.json(), composer: currentComposer() }
        return new Response(null, { status: 204 })
      },
      () => true,
      () => MODELS,
    )

    await handle(post({ message: 'hi', id: 'c1', composer: { model: 'openrouter/b' } }))

    expect(seen).toEqual({ body: { message: 'hi', id: 'c1' }, composer: { model: 'openrouter/b' } })
  })

  it('answers 400 naming a refused composer', async () => {
    const handle = withComposer(
      () => Promise.resolve(new Response(null, { status: 204 })),
      () => true,
      () => MODELS,
    )

    const response = await handle(
      post({ message: 'hi', id: 'c1', composer: { model: 'openrouter/z' } }),
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'composer_invalid' })
  })

  it('holds a post that does not declare its length to the message bound', async () => {
    const handle = withComposer(
      () => Promise.resolve(new Response(null, { status: 204 })),
      () => true,
      () => MODELS,
    )
    const big = Buffer.from('x'.repeat(70_000)).toString('base64')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({
              message: 'hi',
              id: 'c1',
              composer: { attachments: [{ name: 'a.txt', type: 'text/plain', data: big }] },
            }),
          ),
        )
        controller.close()
      },
    })

    const response = await handle(
      new Request('http://localhost/webchat/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit),
    )

    expect(response.status).toBe(413)
  })

  it('takes a file past the message bound when the post declares its length', async () => {
    let seen: unknown
    const handle = withComposer(
      () => {
        seen = currentComposer().attachments?.length
        return Promise.resolve(new Response(null, { status: 204 }))
      },
      () => true,
      () => MODELS,
    )
    const big = Buffer.from('x'.repeat(70_000)).toString('base64')

    const body = JSON.stringify({
      message: 'hi',
      id: 'c1',
      composer: { attachments: [{ name: 'a.txt', type: 'text/plain', data: big }] },
    })

    const response = await handle(
      new Request('http://localhost/webchat/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
        body,
      }),
    )

    expect([response.status, seen]).toEqual([204, 1])
  })

  it('leaves a post the gate refuses to the gate, unread', async () => {
    let reached = false
    const handle = withComposer(
      () => {
        reached = true
        return Promise.resolve(new Response(null, { status: 401 }))
      },
      () => false,
      () => MODELS,
    )

    const response = await handle(
      post({ message: 'hi', id: 'c1', composer: { model: 'openrouter/z' } }),
    )

    expect([reached, response.status]).toEqual([true, 401])
  })
})
