/**
 * The owner schedules from a chat, and the job answers in that chat (getloopscale/loopzero#53). On
 * 2026-12-09 the chat agent held no schedule tool and answered that it had no clock; OpenClaw
 * scheduled "in 2 minutes, send me X here" and delivered X to the same chat.
 *
 * Over the real SDK and a model stub that calls `schedule_job`; the scheduled run is a fake worker
 * that answers the text, as it would after reading the job's prompt.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { ownerChatTarget } from '../src/scheduler/scheduler-wiring.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { assistant, FakeAgent, finished } from './fakes.js'
import { startModelStub } from './model-stub.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'
const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'

const running: RunningLoopClaw[] = []
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function start() {
  const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-schedule-chat-'))
  const stub = await startModelStub([
    { toolCalls: [{ name: 'schedule_job', args: { after: '1s', prompt: "Answer only: 'scheduling test: ok'" } }] },
    { text: 'Scheduled.' },
  ])
  cleanups.push(() => stub.close())
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_MODEL: 'lmstudio/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_STATE_DIR: join(workspace, 'state'),
      LOOPCLAW_WORKSPACE: workspace,
    },
    cwd: workspace,
    // The scheduled run's worker.
    agentFactory: () =>
      new FakeAgent({ frames: [assistant('scheduling test: ok'), finished()], result: { status: 'finished', result: 'scheduling test: ok' } as { status: string } }),
    getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'lmstudio/stub', url: stub.url } }),
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-schedule-assets-')),
  })
  running.push(app)
  await app.loop.ready
  const base = `http://127.0.0.1:${app.address().port}`
  const minted = await fetch(`${base}/control/browsers/link`, { method: 'POST', headers: { authorization: `Bearer ${CONTROL_TOKEN}` } })
  const { ticket } = (await minted.json()) as { ticket: string }
  const signedIn = await fetch(`${base}/webchat/access/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ ticket }),
  })
  const owner = { cookie: signedIn.headers.getSetCookie()[0]!.split(';')[0]!, 'sec-fetch-site': 'same-origin' }
  return { base, owner }
}

describe('a job scheduled from the owner WebChat chat', () => {
  it('answers in that chat at its time', async () => {
    const { base, owner } = await start()
    const chatId = randomUUID()

    await (
      await fetch(`${base}/webchat/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...owner },
        body: JSON.stringify({ message: "in 1 second, send me 'scheduling test: ok' here", id: chatId }),
      })
    ).text()

    await vi.waitFor(
      async () => {
        const read = await fetch(`${base}/webchat/scheduled?chat=${chatId}`, { headers: owner })
        const { messages } = (await read.json()) as { messages: { text: string }[] }
        expect(messages.map((message) => message.text)).toEqual(['scheduling test: ok'])
      },
      { timeout: 15_000, interval: 200 },
    )
  }, 30_000)

  it("keeps another chat's answers out", async () => {
    const { base, owner } = await start()

    const read = await fetch(`${base}/webchat/scheduled?chat=${randomUUID()}`, { headers: owner })

    expect(await read.json()).toEqual({ messages: [] })
  })

  it('refuses a tab holding only the WebChat token', async () => {
    const { base } = await start()

    const read = await fetch(`${base}/webchat/scheduled?chat=${randomUUID()}`, { headers: { authorization: `Bearer ${WEBCHAT_TOKEN}` } })

    expect(read.status).toBe(401)
  })
})

describe('where an owner chat job answers', () => {
  const event = (platform: string, id: string) => ({ platform, channel: { type: 'dm', id } }) as unknown as MessageEvent

  it('is the channel chat itself', () => {
    expect(ownerChatTarget(event('telegram', '42'), true)).toEqual({ platform: 'telegram', channelId: '42' })
  })

  it('is the local inbox under the chat id for a WebChat chat, which no adapter reaches', () => {
    expect(ownerChatTarget(event('webchat', 'abc'), true)).toEqual({ platform: 'inbox', channelId: 'webchat-abc' })
  })

  it('is nowhere for a WebChat chat with no inbox', () => {
    expect(ownerChatTarget(event('webchat', 'abc'), false)).toBeUndefined()
  })
})
