import { describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli.js'
import { harness } from '../support/cli-harness.js'
import { liveModelEnv, liveModelSecrets, requireLiveModel, skipKeyCheck } from './support/live-model.js'

/**
 * `loopclaw infer` against real providers (OC-154): one text turn on `LOOPCLAW_MODEL` and one
 * embedding through OpenRouter, both read from the process environment the way the start reads them.
 *
 * Runs with LOOPCLAW_LIVE=1 and LOOPCLAW_MODEL with its credential; the embedding needs OPENROUTER_API_KEY.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const EMBEDDING_KEY_SKIP = skipKeyCheck('infer.live.test.ts (embedding create)', 'the embedding runs on OpenRouter', process.env, ['OPENROUTER_API_KEY'])

async function infer(...args: string[]) {
  const h = harness()
  const env: NodeJS.ProcessEnv = { ...h.io.env, ...liveModelEnv() }
  // The embedding goes through OpenRouter on its key whatever the model runs on.
  for (const name of ['LOOPCLAW_MODEL', 'OPENROUTER_API_KEY'])
    if (process.env[name] !== undefined) env[name] = process.env[name]!
  const code = await runCli(['infer', ...args], { ...h.io, env })
  return { code, out: h.stdout(), envelope: JSON.parse(h.stdout()) as Record<string, unknown> }
}

describe.skipIf(!LIVE)('loopclaw infer, live', () => {
  it('model run answers with the text of a real model turn', { timeout: 120_000 }, async () => {
    requireLiveModel()
    const { code, envelope, out } = await infer('model', 'run', '--prompt', 'Reply with exactly the word: pong')
    expect(code, out).toBe(0)
    expect(envelope).toMatchObject({ version: 1, ok: true, capability: 'model.run', model: process.env.LOOPCLAW_MODEL })
    expect(String((envelope.outputs as { text: string }[])[0]?.text).toLowerCase()).toContain('pong')
    for (const secret of liveModelSecrets()) expect(out).not.toContain(secret)
  })

  it.skipIf(EMBEDDING_KEY_SKIP)('embedding create returns one real vector per text through OpenRouter', { timeout: 120_000 }, async () => {
    if (!process.env.OPENROUTER_API_KEY) throw new Error('LOOPCLAW_LIVE=1 needs OPENROUTER_API_KEY')
    const { code, envelope, out } = await infer('embedding', 'create', '--provider', 'openrouter', '--text', 'hello', '--text', 'world')
    expect(code, out).toBe(0)
    const outputs = envelope.outputs as { index: number; dimension: number; vector: number[] }[]
    expect(envelope).toMatchObject({ ok: true, provider: 'openrouter', model: 'openai/text-embedding-3-small' })
    expect(outputs.map((output) => output.index)).toEqual([0, 1])
    expect(outputs[0]!.dimension).toBe(1536)
    expect(outputs[0]!.vector).not.toEqual(outputs[1]!.vector)
  })
})
