/**
 * `POST /webchat/rewind` moves a WebChat conversation back to just before one of the owner's
 * messages, so the page can retry a reply or resend an edited message (getloopscale/loopzero#61).
 * The WebChat had no message action at all on 2026-12-09; OpenClaw offered rewind, copy and reply.
 *
 * Over the real SDK and its own transcript files, the model replaced by the loopback stub: what the
 * model is sent after a rewind is the proof that the dropped exchange left the session.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../src/composition.js'
import type { RunningLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { startModelStub } from './session-model-stub.js'
import type { ModelStub } from './session-model-stub.js'

const STUB_KEY = 'sk-stub-key-0123456789'
const TOKEN = 'webchat-token-value-0123456789abcdef'

const running: RunningLoopClaw[] = []
const roots: string[] = []
const stubs: ModelStub[] = []
afterAll(async () => {
  for (const app of running.splice(0)) {
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const stub of stubs.splice(0)) await stub.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function startWebchat(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-rewind-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const stub = await startModelStub()
  stubs.push(stub)
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: STUB_KEY,
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_WEBCHAT_TOKEN: TOKEN,
      ...env,
    },
    agentFactory: () => {
      throw new Error('a WebChat turn built a /control agent')
    },
    getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'openai/stub', url: stub.url } }),
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(root, 'assets-')),
  })
  running.push(app)
  const base = `http://127.0.0.1:${app.address().port}/webchat`
  // The SDK keeps one agent per id in the process: each app gets a chat id of its own.
  const chatId = randomUUID()
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
  const say = async (message: string): Promise<void> => {
    const response = await fetch(`${base}/chat`, { method: 'POST', headers, body: JSON.stringify({ message, id: chatId }) })
    await response.text()
  }
  const rewind = (body: Record<string, unknown>, auth = headers) =>
    fetch(`${base}/rewind`, { method: 'POST', headers: auth, body: JSON.stringify({ sessionId: chatId, ...body }) })
  return { stub, say, rewind }
}

describe.each([
  ['with transcripts kept', { LOOPCLAW_TRANSCRIPTS: 'on' }],
  ['with transcripts off (the default)', {}],
])('a WebChat conversation rewound %s', (_label, env) => {
  it('sends the model nothing from the dropped exchange', async () => {
    const { stub, say, rewind } = await startWebchat(env)
    await say('first question')
    await say('second question')

    const answered = await rewind({ beforeUserTurn: 2 })
    await say('second question, edited')

    expect(answered.status).toBe(204)
    expect(stub.userTexts(stub.requests.at(-1)!)).toEqual(['first question', 'second question, edited'])
  })
})

describe('the rewind route', () => {
  it('refuses a request without the WebChat token', async () => {
    const { rewind } = await startWebchat()

    const answered = await rewind({ beforeUserTurn: 1 }, { 'content-type': 'application/json' } as never)

    expect(answered.status).toBe(401)
  })

  it('refuses a turn the conversation does not have', async () => {
    const { say, rewind } = await startWebchat()
    await say('only question')

    const answered = await rewind({ beforeUserTurn: 5 })

    expect(answered.status).toBe(409)
  })

  it('refuses a body that names no turn', async () => {
    const { rewind } = await startWebchat()

    const answered = await rewind({ beforeUserTurn: 0 })

    expect(answered.status).toBe(400)
  })
})
