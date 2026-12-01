import { afterEach, describe, expect, it } from 'vitest'

import { createWebChat, type WebChatListener } from '../../src/web-chat/index.js'

const TOKEN = 'a-token-of-at-least-sixteen-chars'
const post = (
  body: unknown,
  token: string | null = TOKEN,
  headers: Record<string, string> = {},
): Request =>
  new Request('http://chat.test/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('createWebChat', () => {
  it('refuses a token shorter than sixteen characters', () => {
    expect(() => createWebChat({ token: 'short', reply: () => Promise.resolve('x') })).toThrow(
      /at least 16 characters/,
    )
  })

  it('serves the page, its script and its style with a policy that allows nothing from elsewhere', async () => {
    const chat = createWebChat({
      token: TOKEN,
      title: 'Ada <assistant>',
      reply: () => Promise.resolve('x'),
    })
    const page = await chat.handle(new Request('http://chat.test/'))
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(page.headers.get('x-frame-options')).toBe('DENY')
    const html = await page.text()
    expect(html).toContain('<title>Ada &lt;assistant&gt;</title>')
    expect(html).not.toContain(TOKEN)
    const script = await chat.handle(new Request('http://chat.test/app.js'))
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await script.text()).not.toContain(TOKEN)
    expect(
      (await chat.handle(new Request('http://chat.test/app.css'))).headers.get('content-type'),
    ).toBe('text/css; charset=utf-8')
    expect((await chat.handle(new Request('http://chat.test/favicon.ico'))).status).toBe(204)
    expect((await chat.handle(new Request('http://chat.test/other'))).status).toBe(404)
  })

  it('answers a chat post with the reply as a text stream, in order', async () => {
    const seen: [string, string][] = []
    const chat = createWebChat({
      token: TOKEN,
      async *reply(message, chatId) {
        seen.push([message, chatId])
        yield 'Hello, '
        yield 'Ada.'
      },
    })
    const response = await chat.handle(post({ message: 'hi', chatId: 'tab-1' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('Hello, Ada.')
    expect(seen).toEqual([['hi', 'tab-1']])
  })

  it('accepts a reply that is one string', async () => {
    const chat = createWebChat({ token: TOKEN, reply: () => Promise.resolve('whole') })
    expect(await (await chat.handle(post({ message: 'hi', chatId: 'c' }))).text()).toBe('whole')
  })

  it('refuses a post with no token or a wrong one before running anything', async () => {
    let runs = 0
    const chat = createWebChat({ token: TOKEN, reply: () => Promise.resolve(String(++runs)) })
    for (const token of [null, 'a-token-of-at-least-sixteen-charX', '']) {
      const response = await chat.handle(post({ message: 'hi', chatId: 'c' }, token))
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer')
    }
    expect(runs).toBe(0)
  })

  it('refuses a body that is not the expected JSON, a bad chat id and a body over the limit', async () => {
    const chat = createWebChat({
      token: TOKEN,
      maxBodyBytes: 200,
      reply: () => Promise.resolve('x'),
    })
    const status = async (body: unknown): Promise<number> => (await chat.handle(post(body))).status
    expect(await status('not json')).toBe(400)
    expect(await status({ message: '', chatId: 'c' })).toBe(400)
    expect(await status({ message: 'hi' })).toBe(400)
    expect(await status({ message: 'hi', chatId: '../etc' })).toBe(400)
    expect(await status({ message: 'hi', chatId: 'c'.repeat(129) })).toBe(400)
    expect(await status({ message: 'x'.repeat(300), chatId: 'c' })).toBe(413)
    expect((await chat.handle(new Request('http://chat.test/chat'))).status).toBe(405)
  })

  it('answers 500 with no detail when the reply fails before its first piece, and reports the error', async () => {
    const reported: unknown[] = []
    const chat = createWebChat({
      token: TOKEN,
      reply: () => Promise.reject(new Error('the key sk-secret was refused')),
      onError: (error) => reported.push(error),
    })
    const response = await chat.handle(post({ message: 'hi', chatId: 'c' }))
    expect(response.status).toBe(500)
    expect(await response.text()).toBe('The assistant could not answer.')
    expect(reported).toHaveLength(1)
  })

  it('ends the stream with a marked line when the reply fails after it began', async () => {
    const chat = createWebChat({
      token: TOKEN,
      async *reply() {
        yield 'partial'
        throw new Error('boom')
      },
    })
    const text = await (await chat.handle(post({ message: 'hi', chatId: 'c' }))).text()
    expect(text).toBe('partial\n\n[The answer was cut short by an error.]')
  })
})

describe('createWebChat over a socket', () => {
  let listener: WebChatListener | undefined
  afterEach(async () => {
    await listener?.close()
    listener = undefined
  })

  it('listens on loopback, streams a reply and stops', async () => {
    const chat = createWebChat({
      token: TOKEN,
      async *reply(message) {
        yield `you said ${message}`
      },
    })
    listener = await chat.listen(0)
    expect(listener.port).toBeGreaterThan(0)
    const base = `http://127.0.0.1:${listener.port}`
    expect((await fetch(base)).status).toBe(200)
    const response = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'ping', chatId: 'c' }),
    })
    expect(await response.text()).toBe('you said ping')
    await listener.close()
    listener = undefined
    await expect(fetch(base)).rejects.toThrow()
  })

  it('aborts the reply when the client goes away', async () => {
    let aborted: (() => void) | undefined
    const gone = new Promise<void>((resolve) => (aborted = resolve))
    const chat = createWebChat({
      token: TOKEN,
      async *reply(_message, _chatId, signal) {
        signal.addEventListener('abort', () => aborted?.())
        yield 'first'
        await new Promise((resolve) => setTimeout(resolve, 30_000))
      },
    })
    listener = await chat.listen(0)
    const controller = new AbortController()
    const response = await fetch(`http://127.0.0.1:${listener.port}/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'ping', chatId: 'c' }),
      signal: controller.signal,
    })
    await response.body?.getReader().read()
    controller.abort()
    await expect(gone).resolves.toBeUndefined()
  }, 15_000)
})
