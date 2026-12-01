import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  browserAccessAdminRoute,
  createBrowserPairing,
  createTelegramMiniAppSignIn,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'
import { createWebChat, type WebChatListener } from '../../src/web-chat/index.js'

const TOKEN = 'master-token-of-at-least-sixteen-chars'
const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

/** A browser: fetch with the one cookie jar a page has, sending what a same-origin page sends. */
function browser(base: string) {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        'sec-fetch-site': 'same-origin',
        ...(jar.size === 0 ? {} : { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }),
      },
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair!.indexOf('=')
      jar.set(pair!.slice(0, at), pair!.slice(at + 1))
    }
    return response
  }
}

async function start() {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'web-chat-access-')), 's.json'),
  })
  const pairing = createBrowserPairing({ sessions })
  const telegram = createTelegramMiniAppSignIn({
    botToken: BOT_TOKEN,
    sessions,
    isOwner: (id) => id === '42',
  })
  const chat = createWebChat({
    token: TOKEN,
    reply: (message) => Promise.resolve(`echo: ${message}`),
    access: { sessions, pairing, telegram },
  })
  const listener: WebChatListener = await chat.listen(0)
  closers.push(() => listener.close())
  // The approver: a second server, as an owner's CLI would reach it, behind the master token.
  const admin = browserAccessAdminRoute(chat.access!, {
    path: '/owner/browsers',
    authorize: (request) => request.headers.get('authorization') === `Bearer ${TOKEN}`,
  })
  const adminServer = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks)
      void admin(
        new Request(`http://127.0.0.1${incoming.url ?? '/'}`, {
          method: incoming.method ?? 'GET',
          headers: incoming.headers as Record<string, string>,
          ...(body === undefined ? {} : { body }),
        }),
      ).then(async (response) => {
        const answer = response ?? new Response(null, { status: 404 })
        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers))
        outgoing.end(Buffer.from(await answer.arrayBuffer()))
      })
    })
  })
  await new Promise<void>((resolve) => adminServer.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise<void>((resolve) => adminServer.close(() => resolve())))
  return {
    base: `http://127.0.0.1:${listener.port}`,
    adminBase: `http://127.0.0.1:${(adminServer.address() as AddressInfo).port}/owner/browsers`,
    sessions,
  }
}

const chatPost = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ message: 'hi', chatId: 'c1' }),
}

describe('createWebChat with browser access, over HTTP on loopback', () => {
  it('pairs a browser by code approved from a second client, then lets it chat until revoked', async () => {
    const { base, adminBase } = await start()
    const page = browser(base)

    // The browser has no token: it is refused, then asks for a code.
    expect((await page('/chat', chatPost)).status).toBe(401)
    expect((await page('/access/session')).status).toBe(401)
    const started = await page('/access/pair', { method: 'POST' })
    expect(started.status).toBe(201)
    const { code } = (await started.json()) as { code: string }
    expect((await page('/access/pair/claim', { method: 'POST' })).status).toBe(202)

    // The approver: the owner, holding the master token, approves the code from another client.
    const listed = (await (
      await fetch(adminBase, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as {
      pending: { label: string }[]
    }
    expect(listed.pending).toHaveLength(1)
    const approved = await fetch(`${adminBase}/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    expect(approved.status).toBe(200)

    // The browser claims its own session and chats with the cookie alone.
    const claimed = await page('/access/pair/claim', { method: 'POST' })
    expect(claimed.status).toBe(200)
    expect(claimed.headers.get('set-cookie')).toContain('HttpOnly')
    const answered = await page('/chat', chatPost)
    expect(answered.status).toBe(200)
    expect(await answered.text()).toBe('echo: hi')

    // The same code cannot pair a second browser.
    const again = await fetch(`${adminBase}/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ code }),
    })
    expect(again.status).toBe(404)

    // The owner revokes it; the next post is refused.
    const { sessions } = (await (
      await fetch(adminBase, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as {
      sessions: { id: string }[]
    }
    expect(sessions).toHaveLength(1)
    const revoked = await fetch(`${adminBase}/${sessions[0]!.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(revoked.status).toBe(204)
    expect((await page('/chat', chatPost)).status).toBe(401)
  })

  it('opens as a Telegram Mini App: signs the owner in with signed initData and lets the page chat', async () => {
    const { base } = await start()
    const page = browser(base)
    const fields = {
      auth_date: String(Math.floor(Date.now() / 1000)),
      user: JSON.stringify({ id: 42, first_name: 'Ada' }),
    }
    // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- Telegram's published constant, not a secret
    const secretKey = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
    const check = Object.keys(fields)
      .sort((a, b) => (a < b ? -1 : 1))
      .map((key) => `${key}=${fields[key as keyof typeof fields]}`)
      .join('\n')
    const initData = new URLSearchParams({
      ...fields,
      hash: createHmac('sha256', secretKey).update(check).digest('hex'),
    }).toString()

    const shell = await page('/telegram')
    expect(shell.status).toBe(200)
    expect(shell.headers.get('content-security-policy')).toContain(
      'https://telegram.org/js/telegram-web-app.js',
    )
    expect(await shell.text()).toContain('id="log"')
    // The ordinary page keeps its own policy, with no script from elsewhere.
    expect((await page('/')).headers.get('content-security-policy')).not.toContain('telegram.org')

    const signed = await page('/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData }),
    })
    expect(signed.status).toBe(200)
    expect((await page('/access/session')).status).toBe(200)
    expect(await (await page('/chat', chatPost)).text()).toBe('echo: hi')
    // A second use of the same initData is refused.
    expect(
      (await page('/access/telegram', { method: 'POST', body: JSON.stringify({ initData }) }))
        .status,
    ).toBe(401)
  })

  it('still accepts the master token as before', async () => {
    const { base } = await start()
    const answered = await fetch(`${base}/chat`, {
      ...chatPost,
      headers: { ...chatPost.headers, authorization: `Bearer ${TOKEN}` },
    })
    expect(await answered.text()).toBe('echo: hi')
  })
})
