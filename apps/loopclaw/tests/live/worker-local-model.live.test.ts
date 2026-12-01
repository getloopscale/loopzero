import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { type PlacedWorker, startPlacedWorker } from '../support/worker-turns.js'

/**
 * A worker-local model answers a chat turn the gateway routed to it (OC-134): the gateway's own
 * model points at a closed port, so an answer can only come from the paired worker, whose
 * `LOOPCLAW_MODEL` is an Ollama model on this machine and which holds no key at all.
 *
 * Runs with LOOPCLAW_LIVE=1 and `LOOPCLAW_LOCAL_MODEL` naming a model the server at `OLLAMA_HOST`
 * (default `http://127.0.0.1:11434`) already has, such as `ollama/qwen2.5:0.5b`. Without it the
 * case skips.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const LOCAL_MODEL = (process.env.LOOPCLAW_LOCAL_MODEL ?? '').trim()

describe.skipIf(!LIVE || LOCAL_MODEL === '')('a chat turn on a worker-local model', () => {
  const scratch: string[] = []
  const placed: PlacedWorker[] = []
  afterEach(async () => {
    for (const pair of placed.splice(0)) await pair.stop()
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('a paired worker answers a routed chat turn on its own Ollama model while the gateway model is unreachable', { timeout: 420_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-worker-local-'))
    scratch.push(root)
    const pair = await startPlacedWorker({
      root,
      gatewayEnv: {
        LOOPCLAW_MODEL: 'gw/unreachable',
        LOOPCLAW_PROVIDERS: JSON.stringify([{ name: 'gw', baseUrl: 'http://127.0.0.1:9/v1', keyEnv: 'GATEWAY_MODEL_KEY' }]),
        GATEWAY_MODEL_KEY: 'gateway-key-that-must-not-be-used-0123',
      },
      workerEnv: {
        LOOPCLAW_MODEL: LOCAL_MODEL,
        ...(process.env.OLLAMA_HOST === undefined ? {} : { OLLAMA_HOST: process.env.OLLAMA_HOST }),
      },
      workerModel: LOCAL_MODEL,
      answerDeadlineMs: 300_000,
    })
    placed.push(pair)
    const answer = await pair.ask('Reply with the single word: ready', 0)
    expect(answer.text.trim(), `${pair.gateway.output()}\n${pair.worker.output()}`).not.toBe('')
    expect(pair.worker.output()).toContain(`gpu-box is serving turns on ${LOCAL_MODEL}`)
    expect(pair.gateway.output()).not.toContain('turn failed')
  })
})
