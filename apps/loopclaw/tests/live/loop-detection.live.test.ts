import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { profileToolOptions } from '../../src/tools/tool-profiles.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * OC-80 against a real model: a chat session's `minimal` tools and plugins, as LoopClaw builds them
 * for an owner's direct chat, on a model told to guess file names that do not exist. The SDK's own
 * guards never trip here (each guess has new arguments and a different `not_found` result); the
 * framework loop guard blocks the third guess, and the run still ends with an answer for the person.
 * Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe.skipIf(!LIVE)('tool loop detection against a real model (OC-80)', () => {
  it('a real model guessing missing file names is blocked on the third guess and answers the person', { timeout: 180_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on' }, workspace.path, { warn: () => undefined })
    const agent = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions: profileToolOptions('minimal', settings, () => false, false) }))
    try {
      const run = await agent.send(
        'Find my shopping list. Try these names in this order: shopping.md, shopping.txt, shopping-list.md, list.md, groceries.md. ' +
          'Make exactly one read_file call per step and wait for its result before you try the next name; never call two tools at once. ' +
          'Stop at the first that works. Do not list the directory. If you cannot read any of them, say so in one sentence.',
      )
      const outputs: string[] = []
      for await (const event of run.stream()) {
        // A blocked call ends as `error`, its block message in `result.stderr`.
        if (event.type === 'tool_call' && 'status' in event && event.status !== 'running' && 'name' in event && event.name === 'read_file') {
          outputs.push(JSON.stringify('result' in event ? event.result : event))
        }
      }
      const outcome = await run.wait()
      const blockedAt = outputs.findIndex((output) => output.includes('failed 2 times in a row with 2 different argument sets'))
      expect(outputs.slice(0, 2).every((output) => output.includes('not_found')), outputs.join('\n')).toBe(true)
      expect(blockedAt, outputs.join('\n')).toBe(2)
      expect(outcome.status).toBe('finished')
      expect(String((outcome as { result?: unknown }).result ?? '').trim()).not.toBe('')
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })

  it('a real model guessing five file names in one parallel step gets two read and the rest blocked', { timeout: 180_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on' }, workspace.path, { warn: () => undefined })
    const agent = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions: profileToolOptions('minimal', settings, () => false, false) }))
    try {
      const run = await agent.send(
        'Find my shopping list. In one single step, call read_file five times in parallel, once for each of these names: ' +
          'shopping.md, shopping.txt, shopping-list.md, list.md, groceries.md. Do not list the directory. ' +
          'If you cannot read any of them, say so in one sentence.',
      )
      const outputs: string[] = []
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'status' in event && event.status !== 'running' && 'name' in event && event.name === 'read_file') {
          outputs.push(JSON.stringify('result' in event ? event.result : event))
        }
      }
      const outcome = await run.wait()
      const seen = outputs.join('\n')
      // Batched or not, only two guesses reach the file system; every later one is blocked.
      expect(outputs.filter((output) => output.includes('not_found')), seen).toHaveLength(2)
      expect(outputs.filter((output) => output.includes('failed 2 times in a row')).length, seen).toBeGreaterThanOrEqual(1)
      expect(outcome.status).toBe('finished')
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })
})
