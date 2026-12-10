/**
 * A WebChat reply carries its usage to the browser (getloopscale/loopzero#56, #57): the last event
 * of the stream, `finish`, holds the reply's tokens, its time and the model it ran on, which the page
 * shows under the reply and in the composer's context count.
 *
 * Over the real SDK and an OpenAI-compatible stub that reports usage. On 2026-12-09, with loopclaw
 * 0.5.1 installed from npm, every reply ended with a bare `{"type":"finish"}`: a local SDK run streams
 * `system`, `user` and `assistant` and no `status` message, so the turn never produced the `done`
 * the usage rides on, and the page showed no tokens, no time, no cost and no context count.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { startModelStub } from './model-stub.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'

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

async function start(): Promise<string> {
  const stub = await startModelStub([
    { text: 'ok', usage: { prompt_tokens: 120, completion_tokens: 30 } },
  ])
  cleanups.push(() => stub.close())
  vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
  const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-reply-usage-'))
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
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-reply-usage-assets-')),
  })
  running.push(app)
  await app.loop.ready
  return `http://127.0.0.1:${app.address().port}`
}

/** The `finish` event the browser reads last, parsed from the raw stream. */
async function finishOf(
  base: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}/webchat/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${WEBCHAT_TOKEN}` },
    body: JSON.stringify({ message: 'hello', id: randomUUID(), ...body }),
  })
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>)
  const finish = events.find((event) => event.type === 'finish')
  if (finish === undefined) throw new Error(`no finish event in ${JSON.stringify(events)}`)
  return finish
}

it("a reply's finish carries its tokens and its time", async () => {
  const base = await start()

  const finish = await finishOf(base, {})

  expect(finish.messageMetadata).toMatchObject({
    usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
    durationMs: expect.any(Number),
  })
  expect((finish.messageMetadata as { durationMs: number }).durationMs).toBeGreaterThan(0)
})

it("a reply's finish names the model the composer picked", async () => {
  const base = await start()

  const finish = await finishOf(base, { composer: { model: 'openai/picked-model' } })

  expect(finish.messageMetadata).toMatchObject({ model: 'openai/picked-model' })
})
