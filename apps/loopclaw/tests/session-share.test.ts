/** `/share` on a channel and the routes it mounts on the one listener (OC-148, OC-149). */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import type { SessionSnapshot } from 'loopzero-host/session-share'
import type { SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { OWNER_ONLY_REPLY } from '../src/channels/owner-commands.js'
import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import {
  openLoopClawSessionShare,
  readSessionShareSettings,
  SHARE_EMPTY_REPLY,
  sessionShareFirst,
} from '../src/sessions/session-share.js'
import { assistant, FakeAgent, finished, messageEvent, noStream } from './fakes.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const SECRET = 'configured-bot-token-0123456789'
const TOKEN = 'a-share-api-token-of-length'
const HISTORY: SessionMessage[] = [
  { role: 'user', text: `Deploy with ${SECRET}` },
  { role: 'assistant', text: 'Deployed.' },
]

function setup(messages: readonly SessionMessage[] = HISTORY) {
  const stateDir = mkdtempSync(join(tmpdir(), 'loopclaw-session-share-'))
  roots.push(stateDir)
  const settings = readSessionShareSettings({
    LOOPCLAW_SESSION_SHARE: 'on',
    LOOPCLAW_PUBLIC_URL: 'https://claw.example',
    LOOPCLAW_SESSION_SHARE_TOKEN: TOKEN,
  })!
  const share = openLoopClawSessionShare(settings, { stateDir, secrets: [SECRET], write: () => undefined })
  const agent = new FakeAgent({ frames: [assistant('from the model'), finished()] })
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> =>
      work({ agent: agent as never, release: () => undefined }),
    sessionShare: {
      share,
      read: async () => messages,
      keyOf: (event) => `${event.platform}:${event.channel.id}`,
      isOwner: (event) => event.sender.id === 'owner',
    },
  })
  const replies: string[] = []
  const call = async (text: string, sender = 'owner'): Promise<void> => {
    const event = messageEvent('telegram', text, sender)
    const ctx: GatewayContext = { stream: noStream, event, reply: async (reply) => (replies.push(String(reply)), { ok: true, messageId: 'm' }) }
    await handler(event, ctx)
  }
  const serve = sessionShareFirst(share, async () => new Response('next', { status: 299 }))!
  return { call, replies, agent, serve, share }
}

const linkIn = (reply: string): string => /https:\/\/claw\.example\/share\/[A-Za-z0-9_-]{32}/.exec(reply)?.[0] ?? ''

describe('/share on a channel', () => {
  it('answers an owner with a public read-only link whose page masks the configured secret', async () => {
    const t = setup()

    await t.call('/share')

    expect(t.agent.sent).toEqual([])
    const link = linkIn(t.replies[0] ?? '')
    expect(link).not.toBe('')
    const page = await t.serve(new Request(link))
    expect(page?.status).toBe(200)
    const html = await page!.text()
    expect(html).toContain('Deployed.')
    expect(html).not.toContain(SECRET)
  })

  it('ends the conversation links with /share revoke, after which the page is 404', async () => {
    const t = setup()
    await t.call('/share')
    const link = linkIn(t.replies[0] ?? '')

    await t.call('/share revoke')

    expect(t.replies[1]).toBe('Ended 1 link to this conversation.')
    expect((await t.serve(new Request(link)))?.status).toBe(404)
  })

  it('refuses anyone but an owner', async () => {
    const t = setup()

    await t.call('/share', 'stranger')

    expect(t.replies).toEqual([OWNER_ONLY_REPLY])
    expect(t.share.store.list()).toEqual([])
  })

  it('says so when the conversation has nothing to share', async () => {
    const t = setup([])

    await t.call('/share')

    expect(t.replies).toEqual([SHARE_EMPTY_REPLY])
  })
})

describe('the receiving endpoint on the listener', () => {
  it('takes a snapshot with the token and leaves other paths to the next handler', async () => {
    const t = setup()
    const snapshot: SessionSnapshot = {
      version: 1,
      title: 'From another instance',
      source: 'loopclaw',
      owner: 'telegram:7',
      participants: [],
      updatedAt: '2026-11-30T10:00:00.000Z',
      messages: [{ role: 'user', text: 'hello' }],
      toolCallCount: 0,
      truncated: false,
    }

    const posted = await t.serve(
      new Request('https://claw.example/api/v1/shared-sessions', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(snapshot),
      }),
    )

    expect(posted?.status).toBe(201)
    expect(t.share.store.list({ person: 'telegram:7', origin: 'received' })).toHaveLength(1)
    expect((await t.serve(new Request('https://claw.example/v1/models')))?.status).toBe(299)
  })
})

describe('readSessionShareSettings', () => {
  it('is off by default and refuses on without a public URL', () => {
    expect(readSessionShareSettings({})).toBeUndefined()
    expect(() => readSessionShareSettings({ LOOPCLAW_SESSION_SHARE: 'on' })).toThrow(/LOOPCLAW_PUBLIC_URL/)
    expect(() =>
      readSessionShareSettings({ LOOPCLAW_SESSION_SHARE: 'on', LOOPCLAW_PUBLIC_URL: 'https://x.example', LOOPCLAW_SESSION_SHARE_DAYS: '0' }),
    ).toThrow(/1 to 365/)
  })
})
