import { randomBytes } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { parseWidget } from '../../src/canvas/widget.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * The `canvas` tool against a real model, built through the path the process uses. A prompt written
 * for OpenClaw asks for `canvas` by name; the call has to reach a tool and come back as a widget the
 * WebChat page can draw. The value in the widget is made at test time, so a widget produced without
 * the request cannot hold it.
 *
 * Runs with LOOPCLAW_LIVE=1 and the model settings.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe.skipIf(!LIVE)('the canvas tool, live', () => {
  it('a real model asked for canvas calls it and the output is a widget the page draws', { timeout: 120_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and a model key')
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const settings = resolveToolSettings({}, workspace.path)
    const value = `v-${randomBytes(4).toString('hex')}`
    const agent = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions: agentToolOptions(settings) }))
    try {
      const run = await agent.send(`Use the canvas tool to show a metric widget with the label "Build" and the value "${value}". Then reply "shown".`)
      const outputs: Record<string, unknown> = {}
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'completed' && 'result' in event) outputs[String(event.name)] = event.result
      }
      const outcome = await run.wait()
      expect(outcome.status).toBe('finished')
      expect(Object.keys(outputs)).toContain('canvas')
      // The run event carries what the tool returned as `stdout`; the page reads the same text from the message part.
      const returned = (outputs.canvas as { stdout?: unknown }).stdout
      expect(parseWidget(returned)).toEqual({ kind: 'metric', label: 'Build', value })
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })
})
