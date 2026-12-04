/**
 * LoopClaw's Web Push settings and its two attention events (OC-153): an exec waiting for an
 * owner's answer and a device asking to pair. Each sends a generic notification, and its end
 * replaces it under the same tag, never before the first one went out.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createDevicePairing } from 'loopzero-agents/control'
import type { WebPush, WebPushMessage, WebPushSendOptions } from 'loopzero-host/web-push'
import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import {
  createAttentionNotices,
  readWebPushSettings,
  WEB_PUSH_WORKER_PATH,
  webPushWorkerFirst,
  withPairingNotices,
} from '../src/control-plane/web-push.js'
import { createChatExecApproval } from '../src/channels/exec-approval-chat.js'
import { WEBCHAT_ROUTE } from '../src/webchat/paths.js'
import { PUSH_SCOPE, PUSH_WORKER } from '../web/operator-rpc.js'

type Sent = { message: WebPushMessage; options: WebPushSendOptions }

/**
 * A push whose sends are held until `release`, which answers the latest one first: a push service
 * slower for the first request than for the second, so an end sent early would arrive first.
 */
function heldPush() {
  const sent: Sent[] = []
  const gates: (() => void)[] = []
  const push = {
    send: (message: WebPushMessage, options: WebPushSendOptions) =>
      new Promise((resolve) => {
        gates.push(() => {
          sent.push({ message, options })
          resolve([])
        })
      }),
  } as unknown as WebPush
  const release = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      gates.pop()?.()
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { push, sent, release }
}

describe('readWebPushSettings', () => {
  it('is on by default when the admin RPC and a state directory are', () => {
    expect(readWebPushSettings({}, { adminRpc: true, stateDir: '/state' })).toEqual({ subject: 'https://github.com/getloopscale/loopzero', stateDir: '/state' })
    expect(readWebPushSettings({}, { adminRpc: false, stateDir: '/state' })).toBeUndefined()
    expect(readWebPushSettings({ LOOPCLAW_WEB_PUSH: 'off' }, { adminRpc: true, stateDir: '/state' })).toBeUndefined()
  })

  it('refuses LOOPCLAW_WEB_PUSH=on without the admin RPC or a state directory, naming what is missing', () => {
    expect(() => readWebPushSettings({ LOOPCLAW_WEB_PUSH: 'on' }, { adminRpc: false, stateDir: '/state' })).toThrow(/LOOPCLAW_ADMIN_RPC/)
    expect(() => readWebPushSettings({ LOOPCLAW_WEB_PUSH: 'on' }, { adminRpc: true, stateDir: undefined })).toThrow(/LOOPCLAW_STATE_DIR/)
    expect(() => readWebPushSettings({ LOOPCLAW_WEB_PUSH: 'yes' }, { adminRpc: true, stateDir: '/s' })).toThrow(LoopClawConfigError)
  })

  it('takes a mailto: or https: subject and refuses anything else', () => {
    expect(readWebPushSettings({ LOOPCLAW_WEB_PUSH_SUBJECT: 'mailto:me@example.com' }, { adminRpc: true, stateDir: '/s' })?.subject).toBe('mailto:me@example.com')
    expect(() => readWebPushSettings({ LOOPCLAW_WEB_PUSH_SUBJECT: 'me' }, { adminRpc: true, stateDir: '/s' })).toThrow(/LOOPCLAW_WEB_PUSH_SUBJECT/)
  })
})

describe('createAttentionNotices', () => {
  it('sends a generic approval request, then replaces it under the same tag once it is answered', async () => {
    const { push, sent, release } = heldPush()
    const notices = createAttentionNotices(push, () => undefined)
    const settle = notices.approvalWaiting()
    settle()
    await release()
    expect(sent.map((entry) => entry.message.title)).toEqual(['Approval requested', 'Approval updated'])
    const [request, update] = sent
    expect(request?.message.tag).toBe(update?.message.tag)
    expect(request?.message.url).toBe('/webchat#approvals')
    expect(request?.options).toMatchObject({ category: 'approvals', urgency: 'high', ttlSeconds: 120 })
    // Generic text: no command, chat or person reaches a lock screen.
    expect(JSON.stringify(sent)).not.toMatch(/rm -rf|telegram|chat-owner/)
  })

  it('sends a pairing request to the Devices page and its end under the same tag', async () => {
    const { push, sent, release } = heldPush()
    const notices = createAttentionNotices(push, () => undefined)
    notices.pairingRequested('req-1')
    notices.pairingSettled('req-1')
    await release()
    expect(sent.map((entry) => [entry.message.title, entry.message.tag, entry.options.category])).toEqual([
      ['Pairing requested', 'loopclaw-pairing-req-1', 'pairing'],
      ['Pairing request updated', 'loopclaw-pairing-req-1', 'pairing'],
    ])
    expect(sent[0]?.message.url).toBe('/webchat#devices')
  })

  it('reports a send that failed, and keeps going', async () => {
    const lines: string[] = []
    const push = { send: () => Promise.reject(new Error('disk full')) } as unknown as WebPush
    const notices = createAttentionNotices(push, (line) => lines.push(line))
    notices.pairingRequested('req-2')
    await new Promise((resolve) => setImmediate(resolve))
    expect(lines).toEqual(['loopclaw: web push: the pairing notification failed: disk full'])
  })
})

describe('the attention events', () => {
  it('a chat exec waiting for /approve sends the request, and its answer the update', async () => {
    const { push, sent, release } = heldPush()
    const notices = createAttentionNotices(push, () => undefined)
    const chat = createChatExecApproval({ env: {}, keyOf: () => 'k', isOwner: () => true, send: () => Promise.resolve(), timeoutMs: 20, notices })
    // No conversation of that key is open, so the approver refuses at once: the update still follows the request.
    expect(await chat.options.ask('ls', { agentId: 'loopclaw-k-g0' })).toBe('deny')
    await release()
    expect(sent.map((entry) => entry.message.title)).toEqual(['Approval requested', 'Approval updated'])
  })

  it('a device that redeems a code sends the pairing request; the owner approving it sends the update', async () => {
    const { push, sent, release } = heldPush()
    const devices = withPairingNotices(createDevicePairing({ dir: mkdtempSync(join(tmpdir(), 'web-push-pairing-')) }), createAttentionNotices(push, () => undefined))
    const request = devices.request(devices.issueCode(), 'Phone', 'credential-of-the-phone-0123456789abcdef')
    if (!request.ok) throw new Error('the request was refused')
    await devices.approve(request.id)
    await release()
    expect(sent.map((entry) => entry.message.title)).toEqual(['Pairing requested', 'Pairing request updated'])
    expect(devices.paired().map((device) => device.name)).toEqual(['Phone'])
  })

  it('a refused redemption sends nothing', async () => {
    const { push, sent, release } = heldPush()
    const devices = withPairingNotices(createDevicePairing({ dir: mkdtempSync(join(tmpdir(), 'web-push-pairing-')) }), createAttentionNotices(push, () => undefined))
    expect(devices.request('000000', 'Phone', 'credential-of-the-phone-0123456789abcdef').ok).toBe(false)
    await release()
    expect(sent).toEqual([])
  })
})

describe('webPushWorkerFirst', () => {
  it('serves the service worker script, allowed to cover /webchat, without the WebChat token', async () => {
    const handler = webPushWorkerFirst(() => Promise.resolve(new Response('next', { status: 404 })))
    const response = await handler(new Request(`http://127.0.0.1${WEB_PUSH_WORKER_PATH}`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/^text\/javascript/)
    expect(response.headers.get('service-worker-allowed')).toBe('/webchat')
    expect(await response.text()).toContain("addEventListener('push'")
    expect((await handler(new Request('http://127.0.0.1/webchat'))).status).toBe(404)
  })

  it('serves the path and scope the panel registers', () => {
    expect(PUSH_WORKER).toBe(WEB_PUSH_WORKER_PATH)
    expect(PUSH_SCOPE).toBe(WEBCHAT_ROUTE)
  })
})
