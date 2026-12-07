import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createLoopClawAgent } from '../../src/agent/create-agent.js'
import { agentOptionsFor } from '../../src/control-plane/agent-factory.js'
import { redactLog } from '../../src/ops/logs.js'

/**
 * Model routes that run on something other than LOOPZERO_API_KEY or OPENROUTER_API_KEY, each with
 * one real turn through LoopClaw's own settings and agent options and the published SDK.
 *
 * OC-44, Hugging Face: `huggingface/<model>` with HF_TOKEN as the only key in the environment the
 * settings read. Runs with LOOPCLAW_LIVE=1 and HF_TOKEN set; `LOOPCLAW_HF_MODEL` overrides the
 * model, which must be one Hugging Face's inference providers serve to that token.
 *
 * OC-119, Abliteration: `abliteration/<model>` with ABLITERATION_API_KEY as the only key. Runs with
 * LOOPCLAW_LIVE=1 and ABLITERATION_API_KEY set; `LOOPCLAW_ABLITERATION_MODEL` overrides the model.
 *
 * OC-120, Muse: `meta/<model>` with no key at all, driving the local `muse` CLI, which must be on
 * PATH and signed in. Runs with LOOPCLAW_LIVE=1 and LOOPCLAW_LIVE_MUSE=1; `LOOPCLAW_MUSE_MODEL`
 * overrides the model.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const HF_TOKEN = (process.env.HF_TOKEN ?? '').trim()
const HF_MODEL = (process.env.LOOPCLAW_HF_MODEL ?? 'huggingface/meta-llama/Llama-3.1-8B-Instruct').trim()
const ABLITERATION_KEY = (process.env.ABLITERATION_API_KEY ?? '').trim()
const ABLITERATION_MODEL = (process.env.LOOPCLAW_ABLITERATION_MODEL ?? 'abliteration/abliterated-model-large-flash').trim()
const MUSE = process.env.LOOPCLAW_LIVE_MUSE === '1'
const MUSE_MODEL = (process.env.LOOPCLAW_MUSE_MODEL ?? 'meta/muse-spark-1.3').trim()

/** One turn on the agent LoopClaw builds for `env`; throws with the run's error, redacted, unless it finished. */
async function answerOf(env: Record<string, string>, secrets: readonly string[]): Promise<string> {
  const agent = await createLoopClawAgent(agentOptionsFor(env as never))
  try {
    const run = await agent.send('Reply with the single word: pong')
    const result = await run.wait()
    if (result.status !== 'finished') {
      throw new Error(redactLog(`turn ended ${result.status}: ${JSON.stringify(result.error ?? null)}`, secrets))
    }
    return result.result ?? ''
  } finally {
    await agent.dispose()
  }
}

describe.skipIf(!LIVE || HF_TOKEN === '')('a Hugging Face model on HF_TOKEN alone', () => {
  it('answers a turn on huggingface/<model> with HF_TOKEN as the only key', { timeout: 120_000 }, async () => {
    const env = { LOOPCLAW_MODEL: HF_MODEL, HF_TOKEN }
    const answer = await answerOf(env, [HF_TOKEN])
    expect(answer.toLowerCase()).toContain('pong')
  })
})

describe.skipIf(!LIVE || ABLITERATION_KEY === '')('an Abliteration model on ABLITERATION_API_KEY alone', () => {
  it('answers a turn on abliteration/<model> with ABLITERATION_API_KEY as the only key', { timeout: 120_000 }, async () => {
    const env = { LOOPCLAW_MODEL: ABLITERATION_MODEL, ABLITERATION_API_KEY: ABLITERATION_KEY }
    const answer = await answerOf(env, [ABLITERATION_KEY])
    expect(answer.toLowerCase()).toContain('pong')
  })
})

describe.skipIf(!LIVE || !MUSE)('a Muse model through the local muse CLI', () => {
  it('answers a turn on meta/<model> with no key in the settings', { timeout: 180_000 }, async () => {
    const authFile = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'muse', 'auth.json')
    if (!existsSync(authFile) && process.env.META_API_KEY === undefined) {
      throw new Error(`muse is not signed in: ${authFile} is missing; run \`muse login\``)
    }
    const answer = await answerOf({ LOOPCLAW_MODEL: MUSE_MODEL }, [])
    expect(answer.toLowerCase()).toContain('pong')
  })
})
