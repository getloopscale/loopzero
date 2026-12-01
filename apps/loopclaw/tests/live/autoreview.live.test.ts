import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { autoReviewTools } from '../../src/tools/auto-review-tool.js'
import type { AgentToolOptions } from '../../src/tools/tool-registry.js'
import { controlAgentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * OC-125 against a real model, through the options a `/control` agent is built with: the workspace
 * is a git repository whose uncommitted change turns `add` into a subtraction. The `/control` agent
 * calls `autoreview`, which captures the change inside the enforced sandbox and has a second, fresh
 * agent with no tool review it. The case reads the tool result off the stream, so a finding the
 * `/control` agent made up without the tool cannot pass. Runs only with LOOPCLAW_LIVE=1.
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

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
}

/** A fresh agent with no tool and no history answers one prompt, as LoopClaw's reviewer does. */
async function freshAnswer(prompt: string, signal: AbortSignal): Promise<string> {
  const agent = await createLoopClawAgent(loopClawAgentOptions(liveModel()))
  try {
    const outcome = await (await agent.send(prompt, { signal })).wait()
    if (outcome.status !== 'finished') throw new Error(`the review ended ${outcome.status}`)
    return String(outcome.result ?? '')
  } finally {
    await agent[Symbol.asyncDispose]()
  }
}

describe.skipIf(!LIVE)('autoreview against a real model (OC-125)', () => {
  it('a /control agent runs autoreview on a broken change and the reviewer reports it as a finding', { timeout: 300_000 }, async () => {
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    // The tools see `<workspace>/files`: the repository goes there, before the settings look for it.
    const repository = join(workspace.path, 'files')
    mkdirSync(repository, { mode: 0o700 })
    git(repository, 'init', '-q', '-b', 'main')
    git(repository, 'config', 'user.email', 'live@example.invalid')
    git(repository, 'config', 'user.name', 'Live')
    writeFileSync(join(repository, 'calc.js'), '/** Returns the sum of a and b. */\nexport function add(a, b) {\n  return a + b\n}\n')
    git(repository, 'add', '.')
    git(repository, 'commit', '-q', '-m', 'add')
    writeFileSync(join(repository, 'calc.js'), '/** Returns the sum of a and b. */\nexport function add(a, b) {\n  return a - b\n}\n')

    const settings = resolveToolSettings({}, workspace.path)
    expect(settings.sandboxEnforced).toBe(true)
    expect(settings.gitRepository).toBe(true)
    const extra: CustomTool[] = autoReviewTools({ LOOPCLAW_AUTOREVIEW: 'on' }, settings, freshAnswer)
    const { model, apiKey } = liveModel()
    const build = (toolOptions: AgentToolOptions) => createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions }))
    const agent = await build(controlAgentToolOptions(settings, build, extra))
    try {
      const run = await agent.send('Call the autoreview tool exactly once with {"mode":"local","maxPriority":"P2"} to review the uncommitted changes of this repository. Do not answer before the tool returns; then tell me what it found.')
      const results: string[] = []
      for await (const event of run.stream()) {
        const call = event as { type?: string; name?: unknown; status?: unknown; result?: unknown }
        if (call.type === 'tool_call' && call.name === 'autoreview' && call.status === 'completed') {
          results.push(typeof call.result === 'string' ? call.result : JSON.stringify(call.result ?? ''))
        }
      }
      const outcome = await run.wait()
      expect(outcome.status, JSON.stringify(outcome).slice(0, 2000)).toBe('finished')
      expect(results.length, `the agent answered without calling autoreview: ${String(outcome.result)}`).toBeGreaterThan(0)
      // The stream carries a custom tool's return as the `stdout` of a result record.
      const recorded = JSON.parse(results[0]!) as { stdout?: string }
      const review = JSON.parse(recorded.stdout ?? results[0]!) as { status: string; target: { files: string[] }; report: { findings: { code_location: { file_path: string } }[] } }
      expect(review.target.files).toEqual(['calc.js'])
      expect(review.status).toBe('findings')
      expect(review.report.findings.some((finding) => finding.code_location.file_path === 'calc.js')).toBe(true)
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })
})
