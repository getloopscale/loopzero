/**
 * The channel seam must answer the handshake a platform sends as a signed POST.
 *
 * Slack's Events API checks a request URL by POSTing `{"type":"url_verification","challenge":…}`,
 * signed like any event, and only subscribes the URL when the response carries the challenge.
 * `handleChannelWebhook` answered every validated POST with `{ ok: true }`, so an app could not
 * register a Slack events URL served by the seam.
 *
 * It is a per-platform map, beside `subscribe` (the GET handshake Meta uses), for the reason the
 * validators are: the shape of the handshake belongs to the platform.
 */
import { createHmac } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { handleChannelWebhook } from '../../packages/loopzero/src/server/agent/channel-webhook.js'
import {
  slack,
  slackChallenge,
} from '../../packages/loopzero/src/server/webhook/providers/slack.js'

const PATH = '/api/agents/support/channels/slack/webhook'
const SIGNING_SECRET = 'fixture-only-not-a-slack-signing-secret'

function signed(body: unknown, secret = SIGNING_SECRET): Request {
  const raw = JSON.stringify(body)
  const ts = Math.floor(Date.now() / 1000)
  const base = `v0:${ts}:${raw}`
  const signature = `v0=${createHmac('sha256', secret).update(base).digest('hex')}`
  return new Request(`http://x${PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': String(ts),
      'x-slack-signature': signature,
    },
    body: raw,
  })
}

const VERIFICATION = {
  token: 'legacy',
  type: 'url_verification',
  challenge: '3eZbrw1aBm2rZgRNFdxV',
}

function config(onMessage: () => void = () => {}) {
  return {
    validators: { slack: slack({ signingSecret: SIGNING_SECRET }) },
    challenge: { slack: slackChallenge() },
    onMessage,
  }
}

describe('handleChannelWebhook — a handshake sent as a signed POST', () => {
  it("echoes Slack's challenge as text/plain and hands nothing to onMessage", async () => {
    const onMessage = vi.fn()

    const res = await handleChannelWebhook(signed(VERIFICATION), PATH, config(onMessage))

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/text\/plain/u)
    await expect(res.text()).resolves.toBe('3eZbrw1aBm2rZgRNFdxV')
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('checks the signature first: a forged handshake gets 401 and no challenge back', async () => {
    const res = await handleChannelWebhook(signed(VERIFICATION, 'guessed'), PATH, config())

    expect(res.status).toBe(401)
    await expect(res.text()).resolves.not.toContain('3eZbrw1aBm2rZgRNFdxV')
  })

  it('hands an event that is not a handshake to onMessage, as before', async () => {
    const onMessage = vi.fn()
    const event = { type: 'event_callback', team_id: 'T1', event: { type: 'app_mention' } }

    const res = await handleChannelWebhook(signed(event), PATH, config(onMessage))

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ ok: true })
    expect(onMessage).toHaveBeenCalledWith({ agent: 'support', platform: 'slack', payload: event })
  })

  it('treats a url_verification without a string challenge as no handshake', () => {
    const read = slackChallenge()

    expect(read({ type: 'url_verification' })).toBeNull()
    expect(read({ type: 'url_verification', challenge: 42 })).toBeNull()
    expect(read(null)).toBeNull()
    expect(read('url_verification')).toBeNull()
  })
})
