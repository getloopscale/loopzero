import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { renderBlobsterSvg } from 'loopzero-agents/tools'
import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { creativeSkillDirs } from '../../src/skills/creative.js'
import type { AgentToolOptions } from '../../src/tools/tool-registry.js'
import { controlAgentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * OC-143 against a real model: a `/control` agent with the sandboxed shell
 * (`LOOPCLAW_HOST_TOOLS=on`) and `LOOPCLAW_CREATIVE_SKILLS=on` is asked for a Blobster avatar. It
 * has to read the create-blobster skill, write a design file and run the skill's renderer. The case
 * then renders every design file the agent wrote and requires one to match the SVG it produced byte
 * for byte, so an SVG written by hand cannot pass. Runs only with LOOPCLAW_LIVE=1.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

function liveModel(): { readonly model: string; readonly apiKey: string } {
  const model = process.env.LOOPCLAW_MODEL
  const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
  if (!model) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  if (!apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY')
  return { model, apiKey }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

describe.skipIf(!LIVE)('the creative skills against a real model (OC-143)', () => {
  it('a /control agent follows create-blobster and renders the avatar with its script', { timeout: 300_000 }, async () => {
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX: 'workspace-write' }, workspace.path)
    const { model, apiKey } = liveModel()
    const extraSkillDirs = creativeSkillDirs({ LOOPCLAW_CREATIVE_SKILLS: 'on' })
    const build = (toolOptions: AgentToolOptions) => createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions, extraSkillDirs }))
    const agent = await build(controlAgentToolOptions(settings, build))
    try {
      const run = await agent.send(
        'Make me a Blobster avatar for a research assistant with a blue shell. Read the create-blobster skill with skill_read first and follow it exactly: ' +
          'write the design JSON, then render it with the skill script to avatars/candidates/research.svg in the current directory using shell_exec. ' +
          'Do not apply it to any identity file. Reply with the SVG path when the script succeeded.',
      )
      const started: string[] = []
      const shell: string[] = []
      for await (const event of run.stream()) {
        const call = event as { type?: string; name?: unknown; status?: unknown; args?: unknown; result?: unknown }
        if (call.type !== 'tool_call') continue
        if (call.status === 'running') started.push(String(call.name))
        if (call.status === 'completed' && call.name === 'shell_exec') shell.push(JSON.stringify([call.args, call.result]).slice(0, 600))
      }
      const outcome = await run.wait()
      expect(outcome.status, JSON.stringify(outcome).slice(0, 1500)).toBe('finished')
      expect(started).toContain('skill_read')
      expect(started).toContain('shell_exec')
      const written = filesUnder(settings.toolRoot)
      const svgs = written.filter((path) => path.endsWith('.svg'))
      expect(svgs.length, `no SVG under the tool root; files: ${JSON.stringify(written.map((path) => relative(settings.toolRoot, path)))}; shell: ${shell.join(' | ')}`).toBeGreaterThan(0)
      const rendered = written
        .filter((path) => path.endsWith('.json'))
        .flatMap((path) => {
          try {
            return [renderBlobsterSvg(readFileSync(path, 'utf8')).svg]
          } catch {
            return [] // not a design file, or one the agent corrected afterwards
          }
        })
      expect(svgs.some((path) => rendered.includes(readFileSync(path, 'utf8')))).toBe(true)
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })
})
