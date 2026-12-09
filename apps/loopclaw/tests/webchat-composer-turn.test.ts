/**
 * The WebChat composer end to end (getloopscale/loopzero#56): an attached file reaches the model, a
 * picked model is the one asked and named in the usage line, and a picked effort changes the request.
 * Over the real SDK and an OpenAI-compatible stub that records each request body.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { type ModelStub, startModelStub } from './model-stub.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const running: RunningLoopClaw[] = []
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const cleanup of cleanups.splice(0)) await cleanup()
  vi.unstubAllEnvs()
})

async function start(): Promise<{ base: string; stub: ModelStub; log: () => string }> {
  const stub = await startModelStub([{ text: 'ok' }])
  cleanups.push(() => stub.close())
  vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
  const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-composer-'))
  const captured = capturingStream()
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_MODEL: 'openai/main-model',
      LOOPCLAW_MODEL_FALLBACK: 'openai/picked-model',
      OPENAI_API_KEY: 'sk-stub-key-0123456789',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_STATE_DIR: join(workspace, 'state'),
      LOOPCLAW_WORKSPACE: workspace,
    },
    cwd: workspace,
    agentFactory: () => {
      throw new Error('a WebChat turn built a /control agent')
    },
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [captured],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-composer-assets-')),
  })
  running.push(app)
  await app.loop.ready
  return { base: `http://127.0.0.1:${app.address().port}`, stub, log: () => captured.text() }
}

async function post(base: string, composer: unknown): Promise<Response> {
  const response = await fetch(`${base}/webchat/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${WEBCHAT_TOKEN}` },
    body: JSON.stringify({ message: 'look at this', id: randomUUID(), composer }),
  })
  await response.clone().text()
  return response
}

const sent = (stub: ModelStub): string => JSON.stringify(stub.requests[0] ?? {})

describe('the WebChat composer', () => {
  it('hands an attached text file to the model', async () => {
    const { base, stub } = await start()

    await post(base, {
      attachments: [
        {
          name: 'notes.md',
          type: 'text/markdown',
          data: Buffer.from('composer-token-5e1').toString('base64'),
        },
      ],
    })

    expect(sent(stub)).toContain('composer-token-5e1')
    expect(sent(stub)).toContain('notes.md')
  })

  it('hands an attached image to the model as an image', async () => {
    const { base, stub } = await start()

    await post(base, { attachments: [{ name: 'dot.png', type: 'image/png', data: PNG }] })

    expect(sent(stub)).toContain(PNG.slice(0, 40))
  })

  it('asks the picked model and names it in the usage line', async () => {
    const { base, stub, log } = await start()

    await post(base, { model: 'openai/picked-model' })

    expect(stub.requests[0]?.model).toBe('picked-model')
    await vi.waitFor(() => expect(log()).toMatch(/usage webchat openai\/picked-model/))
  })

  it('changes the request with a picked effort', async () => {
    const plain = await start()
    await post(plain.base, {})
    const picked = await start()

    await post(picked.base, { effort: 'high' })

    expect(sent(plain.stub)).not.toMatch(/"high"/)
    expect(sent(picked.stub)).toMatch(/"high"/)
  })

  it('refuses a model outside the configured list', async () => {
    const { base, stub } = await start()

    const response = await post(base, { model: 'openai/not-configured' })

    expect(response.status).toBe(400)
    expect(stub.requests).toEqual([])
  })

  it('offers the configured models and the effort levels in the overview', async () => {
    const { base } = await start()

    const overview = (await (
      await fetch(`${base}/webchat/overview`, {
        headers: { authorization: `Bearer ${WEBCHAT_TOKEN}` },
      })
    ).json()) as {
      composer: { models: string[]; efforts: string[] }
    }

    expect(overview.composer.models).toEqual(['openai/main-model', 'openai/picked-model'])
    expect(overview.composer.efforts).toContain('high')
  })
})
