import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveTrustPosture } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import type { AgentOutputEvent } from 'loopzero-presenter'
import type { WireChunk } from 'loopzero-presenter/wire'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AgentBuilder } from '../../src/bridge/agent-builder.js'
import { runHeadlessTurn } from '../../src/commands/headless-turn.js'
import { streamAgentTurnInProcess } from '../../src/in-process-turn.js'
import { codingAgentPreset } from '../../src/presets-entry.js'

/**
 * getloopscale/loopzero#163: a call the person refused through `awaitApproval` reached the stream as
 * a plain tool error ("An error occurred.") with no refusal, so a surface could not tell a person's
 * "no" from a tool that failed. The wire carried the refusal; the reader `runHeadlessTurn` uses
 * dropped it. This drives the real SDK loop against a scripted model and reads the turn the way the
 * issue did.
 */
let cwd: string

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'refused-approval-'))
  await writeFile(join(cwd, 'sum.js'), 'export const sum = (a, b) => a - b\n')
})
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true })
})

describe('a refused approval in an in-process turn', () => {
  it('reaches runHeadlessTurn as a tool result refused by a human', async () => {
    const server = await startScriptedModelServer({
      steps: [
        {
          toolCalls: [
            {
              id: 'call_edit',
              name: 'Edit',
              input: { path: 'sum.js', old_string: 'a - b', new_string: 'a + b' },
            },
          ],
        },
        { text: 'The edit was refused.' },
      ],
    })
    const posture = resolveTrustPosture<'projectSettings'>({
      capabilities: ['projectSettings'],
      isTrusted: () => false,
    })
    const agent = AgentBuilder.create()
      .input(z.object({ message: z.string() }))
      .model(server.model)
      .capability(codingAgentPreset({ cwd, sandboxMode: 'workspace-write', posture }))
      .build()

    const results: AgentOutputEvent[] = []
    try {
      const chunks = streamAgentTurnInProcess({ default: agent }, 'local', {
        message: 'Fix the bug in sum.js.',
        awaitApproval: () => Promise.resolve(false),
      }) as AsyncIterable<WireChunk>
      await runHeadlessTurn(chunks, {
        io: { out: () => undefined, err: () => undefined },
        format: (event) => {
          if (event.type === 'tool-result') results.push(event)
          return undefined
        },
      })
      server.assertConsumed()
    } finally {
      await server.close()
    }

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ name: 'Edit', isError: true, refusal: { by: 'human' } })
    expect(await readdir(cwd)).toEqual(['sum.js'])
  })
})
