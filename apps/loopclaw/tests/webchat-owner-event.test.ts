import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createBrowserAccess,
  createSignInLinks,
  openBrowserSessionStore,
} from 'loopzero-host/browser-access'
import { describe, expect, it } from 'vitest'

import { TRUSTED_IDENTITY_HEADER } from '../src/control-plane/trusted-proxy.js'
import type { TurnRunner } from '../src/control-plane/turn.js'
import { platformAuthenticatesSender } from '../src/authorization/policy.js'
import { webchatEvent } from '../src/webchat/chat-id.js'
import { WEBCHAT_ROUTE } from '../src/webchat/paths.js'
import { createWebchatRoutes } from '../src/webchat/routes.js'

/**
 * Who a WebChat turn speaks as (getloopscale/loopzero#52): the owner only for a browser holding an
 * owner's session. A tab with the WebChat token and a proxy-authenticated visitor stay a group chat
 * with no tool, even when the visitor's browser also carries a session cookie.
 */

const TOKEN = 'webchat-token-value-0123456789abcdef'

async function setup(trustedProxy: boolean) {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'webchat-owner-event-')), 's.json'),
  })
  const signInLinks = createSignInLinks({ sessions })
  const access = createBrowserAccess({
    basePath: WEBCHAT_ROUTE,
    cookieName: 'loopclaw_session',
    sessions,
    signInLinks,
  })
  const seen: { type: string; sender: string }[] = []
  const turnFor = (chatId: string): TurnRunner => {
    const event = webchatEvent(chatId) as unknown as {
      channel: { type: string }
      sender: { id: string }
    }
    seen.push({ type: event.channel.type, sender: event.sender.id })
    return (async () => ({ ok: true })) as unknown as TurnRunner
  }
  const handle = createWebchatRoutes({
    token: TOKEN,
    turnFor,
    assetsDir: '/nonexistent',
    trustedProxy,
    access,
  })
  const signedIn = await handle(
    new Request('http://localhost/webchat/access/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: signInLinks.issue().ticket }),
    }),
  )
  const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0]!
  const post = async (headers: Record<string, string>): Promise<void> => {
    const response = await handle(
      new Request('http://localhost/webchat/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ message: 'hi', id: 'chat-1' }),
      }),
    )
    await response.text()
  }
  return { post, seen, cookie }
}

describe('who a WebChat turn speaks as', () => {
  it("is the owner's direct chat for a browser holding an owner's session", async () => {
    const { post, seen, cookie } = await setup(false)

    await post({ cookie })

    expect(seen).toEqual([{ type: 'dm', sender: 'owner' }])
  })

  it('is a group chat for a tab holding the WebChat token', async () => {
    const { post, seen } = await setup(false)

    await post({ authorization: `Bearer ${TOKEN}` })

    expect(seen).toEqual([{ type: 'group', sender: 'webchat' }])
  })

  it('is a group chat for a proxy-authenticated visitor, session cookie or not', async () => {
    const { post, seen, cookie } = await setup(true)

    await post({ cookie, [TRUSTED_IDENTITY_HEADER]: 'visitor@example.com' })

    expect(seen).toEqual([{ type: 'group', sender: 'webchat' }])
  })
})

describe('the owner of a WebChat chat', () => {
  // On 2026-12-09 the owner's WebChat chat got the owner's tool profile but not the owner's scope: the
  // memory scope and the tools an owner's direct chat adds (research jobs, schedules) stayed out.
  it('counts as an authenticated sender, since the route names it from the session', () => {
    expect(platformAuthenticatesSender('webchat')).toBe(true)
  })
})
