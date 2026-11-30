import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { checkHostToolsPosture, resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'
import { type RecordingProxy, startRecordingProxy } from './support/recording-proxy.js'

/**
 * OC-54 against a real model: a tool result older than `LOOPCLAW_PRUNE_TOOL_RESULT_ROUNDS` rounds
 * is gone from the next request LoopClaw sends, replaced by the SDK's stub, while the newest result
 * is still whole. A loopback proxy records each request body as it leaves. Runs only with
 * LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const UPSTREAM = process.env.LOOPCLAW_LIVE_UPSTREAM ?? 'https://openrouter.ai/api/v1'
const FILES = ['one.txt', 'two.txt', 'three.txt'] as const

const closers: (() => Promise<void> | void)[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const close of closers.splice(0)) await close()
})

describe.skipIf(!LIVE)('pruning aged tool results against a real model (OC-54)', () => {
  it('a later request carries the stub in place of the first tool result, and the newest result whole', { timeout: 240_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    // Read when the agent's options are built: one round stays whole.
    vi.stubEnv('LOOPCLAW_PRUNE_TOOL_RESULT_ROUNDS', '1')
    const workspace = makeHostToolsWorkspace()
    closers.push(() => workspace.remove())
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: '' }, workspace.path)
    checkHostToolsPosture(settings, [{ path: join(workspace.path, 'state'), variable: 'LOOPCLAW_STATE_DIR' }])
    const tokens = FILES.map(() => `tok-${randomBytes(6).toString('hex')}`)
    FILES.forEach((file, index) => writeFileSync(join(settings.toolRoot, file), `${tokens[index]}\n`))
    const proxy: RecordingProxy = await startRecordingProxy(UPSTREAM)
    closers.push(() => proxy.close())

    const agent = await createLoopClawAgent(loopClawAgentOptions({ model: { id: model, url: proxy.url }, apiKey, toolOptions: agentToolOptions(settings) }))
    closers.push(() => agent[Symbol.asyncDispose]())
    const run = await agent.send(
      `Read ${FILES.join(', then ')} with the read_file tool. Make exactly one tool call per step and wait for its result before the next. After the third, reply with the content of ${FILES[2]} only.`,
    )
    for await (const event of run.stream()) void event
    const outcome = await run.wait()
    if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify(outcome)}`)

    // The request that follows the third read: two rounds are older than the one kept.
    const withThird = proxy.bodies.filter((body) => body.includes(tokens[2]!))
    expect(withThird.length, `requests sent: ${String(proxy.bodies.length)}`).toBeGreaterThan(0)
    const last = withThird.at(-1)!
    expect(last).toContain('[tool result pruned: older than 1 rounds]')
    expect(last).not.toContain(tokens[0])
    // The same result was whole in the request right after it was produced, so it was pruned, never missing.
    expect(proxy.bodies.some((body) => body.includes(tokens[0]!))).toBe(true)
  })
})
