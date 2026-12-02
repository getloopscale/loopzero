import { Agent } from 'loopzero-sdk'
import { startScriptedModelServer, type ScriptedStep } from 'loopzero-sdk/testing'
import { describe, expect, it } from 'vitest'

import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LOOP_REPEAT_LIMIT, LOOP_WINDOW, untrustedContentSendOptions } from '../src/agent/untrusted-content.js'
import { profileToolOptions } from '../src/tools/tool-profiles.js'
import { resolveToolSettings } from '../src/tools/tool-settings.js'

// The repeat guard is the SDK's window guard (`sendDefaults.doomLoop`), set once for every agent (#2702).
// These tests run a real SDK agent against a scripted model with the app's send defaults.

const call = (input: Record<string, unknown>, name = 'probe'): ScriptedStep => ({ toolCalls: [{ name, input }] })

async function run(steps: readonly ScriptedStep[]): Promise<{ executed: string[]; toolResults: string[]; stopped: boolean | undefined }> {
  const server = await startScriptedModelServer({ steps })
  const executed: string[] = []
  try {
    const tool = (name: string) => ({
      name,
      description: name,
      inputSchema: { type: 'object' as const },
      handler: (input: Record<string, unknown>) => {
        executed.push(`${name}:${JSON.stringify(input)}`)
        return `ok ${executed.length}`
      },
    })
    const agent = await Agent.create({
      apiKey: 'local',
      model: server.model,
      local: { cwd: process.cwd() },
      tools: [tool('probe'), tool('other')],
      sendDefaults: untrustedContentSendOptions(),
    })
    const result = await (await agent.send('go', { maxIterations: 60 })).wait()
    const toolResults = server.requests.flatMap((request) =>
      request.messages.filter((message) => message.role === 'tool').map((message) => JSON.stringify(message.content)),
    )
    return { executed, toolResults, stopped: (result as { stoppedByDoomLoop?: boolean }).stoppedByDoomLoop }
  } finally {
    await server.close()
  }
}

describe('loop detection (SDK window guard)', () => {
  it('carries limit 3 and window 20 in the send defaults', () => {
    expect(untrustedContentSendOptions().doomLoop).toEqual({ window: LOOP_WINDOW, windowRepeatLimit: LOOP_REPEAT_LIMIT })
    expect([LOOP_REPEAT_LIMIT, LOOP_WINDOW]).toEqual([3, 20])
  })

  it('runs three identical calls and blocks the fourth with a stated reason, then the run continues', async () => {
    const same = { path: 'a.txt' }
    const { executed, toolResults } = await run([call(same), call(same), call(same), call(same), call({ path: 'b.txt' }), { text: 'done' }])
    expect(executed.filter((entry) => entry === `probe:${JSON.stringify(same)}`)).toHaveLength(3)
    expect(executed).toContain('probe:{"path":"b.txt"}')
    expect(toolResults.some((content) => /Blocked: `probe` was already called 3 times/.test(content))).toBe(true)
  })

  it('lets different arguments and different tools through', async () => {
    const steps: ScriptedStep[] = []
    for (let i = 0; i < 6; i++) steps.push(call({ path: `${i}` }))
    for (let i = 0; i < 3; i++) steps.push(call({ path: 'a' }, 'other'))
    steps.push({ text: 'done' })
    const { executed, toolResults } = await run(steps)
    expect(executed).toHaveLength(9)
    expect(toolResults.some((content) => /Blocked:/.test(content))).toBe(false)
  })

  it('forgets calls that left the window', async () => {
    const same = { path: 'a.txt' }
    const steps: ScriptedStep[] = [call(same), call(same), call(same)]
    for (let i = 0; i < LOOP_WINDOW; i++) steps.push(call({ path: `${i}` }, i % 2 === 0 ? 'probe' : 'other'))
    steps.push(call(same), { text: 'done' })
    const { executed, toolResults } = await run(steps)
    expect(executed.filter((entry) => entry === `probe:${JSON.stringify(same)}`)).toHaveLength(4)
    expect(toolResults.some((content) => /Blocked:/.test(content))).toBe(false)
  })
})

describe('loop detection beyond repeats, through the framework loop guard', () => {
  /** A real SDK agent with a chat session's `minimal` profile: its tools and its plugins, as LoopClaw builds them. */
  async function chatAgentRun(steps: readonly ScriptedStep[], files: Readonly<Record<string, string>> = {}) {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-loop-')))
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on' }, workspace, { warn: () => undefined })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(settings.toolRoot, name), text)
    const { tools, plugins } = profileToolOptions('minimal', settings, () => false, false)
    const server = await startScriptedModelServer({ steps })
    try {
      const agent = await Agent.create({ apiKey: 'local', model: server.model, local: { cwd: workspace }, tools: [...tools], plugins: [...plugins], sendDefaults: untrustedContentSendOptions() })
      const outcome = await (await agent.send('read my notes', { maxIterations: 20 })).wait()
      // The newest tool result each request carried: one per tool round, in order (older ones get pruned).
      const toolResults = server.requests.flatMap((request) => {
        const last = request.messages.at(-1)
        return last?.role === 'tool' ? [JSON.stringify(last.content)] : []
      })
      // Every tool result of the last request's final batch: the calls of one step, in call order.
      const messages = server.requests.at(-1)?.messages ?? []
      let firstOfBatch = messages.length
      while (firstOfBatch > 0 && messages[firstOfBatch - 1]?.role === 'tool') firstOfBatch -= 1
      const batchResults = messages.slice(firstOfBatch).map((message) => JSON.stringify(message.content))
      return { outcome, toolResults, batchResults }
    } finally {
      await server.close()
    }
  }

  it('a chat agent that guesses missing file paths is stopped on the third guess and still answers', async () => {
    const guess = (path: string): ScriptedStep => ({ toolCalls: [{ name: 'read_file', input: { path } }] })
    const { outcome, toolResults } = await chatAgentRun([guess('notes.md'), guess('notes.txt'), guess('NOTES.md'), { text: 'Which file holds your notes?' }])
    expect(toolResults).toHaveLength(3)
    expect(toolResults[2]).toContain('`read_file` failed 2 times in a row with 2 different argument sets')
    expect(outcome.status).toBe('finished')
    expect(outcome.result).toBe('Which file holds your notes?')
  })

  it('a chat agent that guesses four missing paths in one step has the last two blocked and still answers', async () => {
    const guesses = ['notes.md', 'notes.txt', 'NOTES.md', 'Notes.md'].map((path) => ({ name: 'read_file', input: { path } }))
    const { outcome, batchResults } = await chatAgentRun([{ toolCalls: guesses }, { text: 'Which file holds your notes?' }])
    expect(batchResults).toHaveLength(4)
    expect(batchResults.filter((text) => text.includes('not_found'))).toHaveLength(2)
    expect(batchResults.filter((text) => text.includes('`read_file` failed 2 times in a row'))).toHaveLength(2)
    expect(outcome.result).toBe('Which file holds your notes?')
  })

  it('a chat agent cycling through two tools for results it already has is told to answer', async () => {
    const list = (path: string): ScriptedStep => ({ toolCalls: [{ name: 'list_dir', input: { path } }] })
    const read = (path: string): ScriptedStep => ({ toolCalls: [{ name: 'read_file', input: { path } }] })
    // No call is made four times and no tool twice in a row, so neither SDK guard trips; calls 5 to 9 bring nothing new.
    const cycle = [list('.'), read('a.md'), list('./'), read('b.md')]
    const steps: ScriptedStep[] = [...cycle, ...cycle, list('.'), list('./'), { text: 'Both notes say hello.' }]
    const { outcome, toolResults } = await chatAgentRun(steps, { 'a.md': 'hello', 'b.md': 'hello' })
    expect(toolResults).toHaveLength(10)
    expect(toolResults.slice(0, 9).some((text) => text.includes('Blocked'))).toBe(false)
    expect(toolResults[9]).toContain('the last 5 tool calls returned only results already seen')
    expect(outcome.result).toBe('Both notes say hello.')
  })

})
