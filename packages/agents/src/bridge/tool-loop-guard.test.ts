import {
  Agent,
  type CustomTool,
  type PostToolCallContext,
  type PreToolCallContext,
} from 'loopzero-sdk'
import { startScriptedModelServer, type ScriptedStep } from 'loopzero-sdk/testing'
import { describe, expect, it } from 'vitest'

import {
  createToolLoopGuard,
  type ToolLoopDetection,
  type ToolLoopGuardOptions,
} from './tool-loop-guard.js'

type CustomPlugins = NonNullable<Parameters<typeof Agent.create>[0]['plugins']>

type Handler = (ctx: unknown) => unknown

function harness(options?: ToolLoopGuardOptions) {
  const handlers = new Map<string, Handler>()
  const registered = createToolLoopGuard(options).register({
    on: (hook: string, h: Handler) => handlers.set(hook, h),
  } as never)
  // The guard registers its hooks synchronously, so the harness can call them right away.
  expect(registered).toBeUndefined()
  const call = async (
    name: string,
    args: Record<string, unknown>,
    runId = 'run-1',
  ): Promise<unknown> => {
    const pre: PreToolCallContext = { name, args, agentId: 'a', runId }
    return await handlers.get('pre_tool_call')?.(pre)
  }
  const done = (
    name: string,
    args: Record<string, unknown>,
    stdout: string,
    exitCode = 0,
    runId = 'run-1',
  ): void => {
    const post: PostToolCallContext = {
      name,
      args,
      result: { stdout, stderr: '', exitCode },
      agentId: 'a',
      runId,
    }
    handlers.get('post_tool_call')?.(post)
  }
  /** One call that the guard let through, completed with `stdout`. */
  const ran = async (
    name: string,
    args: Record<string, unknown>,
    stdout: string,
    exitCode = 0,
    runId = 'run-1',
  ): Promise<void> => {
    expect(await call(name, args, runId)).toBeUndefined()
    done(name, args, stdout, exitCode, runId)
  }
  return { call, done, ran }
}

describe('createToolLoopGuard: argument churn', () => {
  it('blocks a tool after two failures in a row with different arguments, and lets other tools run', async () => {
    const g = harness()
    for (const path of ['a', 'b']) await g.ran('read_file', { path }, 'not found', 1)
    expect(await g.call('read_file', { path: 'c' })).toMatchObject({
      block: true,
      message: expect.stringContaining('`read_file` failed 2 times'),
    })
    expect(await g.call('list_dir', { path: '.' })).toBeUndefined()
  })

  it('counts a result of the form {"ok":false} as a failure, as the framework tools return it', async () => {
    const g = harness()
    await g.ran('read_file', { path: 'a' }, '{"ok":false,"error":"not_found","path":"a"}')
    await g.ran('read_file', { path: 'b' }, '{"ok":false,"error":"not_found","path":"b"}')
    expect(await g.call('read_file', { path: 'c' })).toMatchObject({ block: true })
  })

  it('does not count a successful result or prose that merely starts with a brace', async () => {
    const g = harness()
    await g.ran('read_file', { path: 'a' }, '{"ok":true}')
    await g.ran('read_file', { path: 'b' }, '{ not json')
    expect(await g.call('read_file', { path: 'c' })).toBeUndefined()
  })

  it('takes a higher limit', async () => {
    const g = harness({ argumentChurnLimit: 4 })
    for (const path of ['a', 'b', 'c']) await g.ran('read_file', { path }, 'not found', 1)
    expect(await g.call('read_file', { path: 'd' })).toBeUndefined()
    g.done('read_file', { path: 'd' }, 'not found', 1)
    expect(await g.call('read_file', { path: 'e' })).toMatchObject({
      block: true,
      message: expect.stringContaining('`read_file` failed 4 times'),
    })
  })

  it('does not count failures with one argument set, which the repeat guard owns', async () => {
    const g = harness({ noProgressLimit: false })
    for (let i = 0; i < 6; i++) await g.ran('read_file', { path: 'a' }, `not found ${String(i)}`, 1)
    expect(await g.call('read_file', { path: 'a' })).toBeUndefined()
  })

  it('resets the count when the tool succeeds', async () => {
    const g = harness()
    await g.ran('read_file', { path: 'a' }, 'not found', 1)
    await g.ran('read_file', { path: 'ok' }, 'contents')
    await g.ran('read_file', { path: 'x' }, 'not found', 1)
    expect(await g.call('read_file', { path: 'w' })).toBeUndefined()
  })

  it('keeps the tool blocked for the rest of the run and starts clean on the next run', async () => {
    const seen: ToolLoopDetection[] = []
    const g = harness({ onDetect: (detection) => seen.push(detection) })
    for (const path of ['a', 'b']) await g.ran('read_file', { path }, 'not found', 1)
    expect(await g.call('read_file', { path: 'e' })).toMatchObject({ block: true })
    expect(await g.call('read_file', { path: 'f' })).toMatchObject({ block: true })
    expect(seen).toEqual([
      { kind: 'argument_churn', tool: 'read_file', calls: 2, distinctArguments: 2, runId: 'run-1' },
    ])
    expect(await g.call('read_file', { path: 'e' }, 'run-2')).toBeUndefined()
  })
})

describe('createToolLoopGuard: no progress', () => {
  it('blocks every tool once five calls in a row return results the run already saw', async () => {
    const seen: ToolLoopDetection[] = []
    const g = harness({ onDetect: (detection) => seen.push(detection) })
    // A, B, then A, B, A, B, A: five repeats of a result already seen.
    await g.ran('status', { job: 1 }, 'running')
    await g.ran('logs', { job: 1 }, 'no new lines')
    for (let i = 0; i < 5; i++)
      await g.ran(
        i % 2 === 0 ? 'status' : 'logs',
        { job: 1 },
        i % 2 === 0 ? 'running' : 'no new lines',
      )
    expect(await g.call('anything_else', {})).toMatchObject({
      block: true,
      message: expect.stringContaining('not making progress'),
    })
    expect(await g.call('status', { job: 1 })).toMatchObject({ block: true })
    expect(seen).toEqual([{ kind: 'no_progress', tool: 'anything_else', calls: 5, runId: 'run-1' }])
  })

  it('treats arguments with reordered keys as the same call', async () => {
    const g = harness({ noProgressLimit: 2 })
    await g.ran('status', { job: 1, verbose: true }, 'running')
    await g.ran('status', { verbose: true, job: 1 }, 'running')
    await g.ran('status', { job: 1, verbose: true }, 'running')
    expect(await g.call('status', { job: 1, verbose: true })).toMatchObject({ block: true })
  })

  it('resets when a call returns something new', async () => {
    const g = harness()
    await g.ran('status', { job: 1 }, 'running')
    for (let i = 0; i < 4; i++) await g.ran('status', { job: 1 }, 'running')
    await g.ran('status', { job: 1 }, 'done')
    expect(await g.call('status', { job: 1 })).toBeUndefined()
  })

  it('stops waiting on a call that never reports, as one vetoed after the guard', async () => {
    const g = harness({ batchWaitMs: 10 })
    // a and b were let through in one batch; neither reports, as when a later plugin vetoed them.
    expect(await g.call('read_file', { path: 'a' })).toBeUndefined()
    expect(await g.call('read_file', { path: 'b' })).toBeUndefined()
    expect(await g.call('read_file', { path: 'c' })).toBeUndefined()
  })

  it('refuses a negative batch wait', () => {
    expect(() => createToolLoopGuard({ batchWaitMs: -1 })).toThrow(/batchWaitMs/)
  })

  it('refuses a limit below 2', async () => {
    expect(() => createToolLoopGuard({ noProgressLimit: 1 })).toThrow(RangeError)
    expect(() => createToolLoopGuard({ argumentChurnLimit: 0 })).toThrow(/argumentChurnLimit/)
  })
})

describe('createToolLoopGuard on a real SDK agent', () => {
  async function guess(plugins: CustomPlugins) {
    const steps: ScriptedStep[] = ['a', 'b', 'c'].map((path) => ({
      toolCalls: [{ name: 'open_file', input: { path } }],
    }))
    steps.push({ text: 'I could not find the file; which path is it?' })
    const server = await startScriptedModelServer({ steps })
    const ran: string[] = []
    const tool: CustomTool = {
      name: 'open_file',
      description: 'open a file',
      inputSchema: { type: 'object' },
      handler: (input) => {
        ran.push(String(input.path))
        throw new Error(`no such file: ${String(input.path)}`)
      },
    }
    try {
      const agent = await Agent.create({
        apiKey: 'local',
        model: server.model,
        local: { cwd: process.cwd() },
        tools: [tool],
        plugins,
      })
      const outcome = await (await agent.send('open the config', { maxIterations: 10 })).wait()
      const last =
        server.requests
          .at(-1)
          ?.messages.filter((m) => m.role === 'tool')
          .map((m) => JSON.stringify(m.content)) ?? []
      return {
        ran,
        status: outcome.status,
        result: outcome.result,
        lastToolResult: last.at(-1) ?? '',
      }
    } finally {
      await server.close()
    }
  }

  it('without the guard, the third failed guess ends the run in an error', async () => {
    const { ran, status } = await guess([])
    expect(ran).toEqual(['a', 'b', 'c'])
    expect(status).toBe('error')
  })

  it('with the guard, the third guess is blocked and the model answers the person', async () => {
    const { ran, status, result, lastToolResult } = await guess([createToolLoopGuard()])
    expect(ran).toEqual(['a', 'b'])
    expect(lastToolResult).toContain('`open_file` failed 2 times in a row')
    expect(status).toBe('finished')
    expect(result).toBe('I could not find the file; which path is it?')
  })

  it('with the guard, a single batch of four guesses runs two and blocks the rest', async () => {
    // The model asks for four paths in one step. The SDK runs up to four calls at once and runs
    // every pre_tool_call hook of a call before its post_tool_call, so without waiting the guard
    // would let all four through before it saw the first failure.
    const steps: ScriptedStep[] = [
      { toolCalls: ['a', 'b', 'c', 'd'].map((path) => ({ name: 'open_file', input: { path } })) },
      { text: 'None of those exist; which path is it?' },
    ]
    const server = await startScriptedModelServer({ steps })
    const ran: string[] = []
    const tool: CustomTool = {
      name: 'open_file',
      description: 'open a file',
      inputSchema: { type: 'object' },
      handler: async (input) => {
        ran.push(String(input.path))
        await new Promise((resolve) => setTimeout(resolve, 20))
        throw new Error(`no such file: ${String(input.path)}`)
      },
    }
    try {
      const agent = await Agent.create({
        apiKey: 'local',
        model: server.model,
        local: { cwd: process.cwd() },
        tools: [tool],
        plugins: [createToolLoopGuard()],
      })
      const outcome = await (await agent.send('open the config', { maxIterations: 10 })).wait()
      const results =
        server.requests
          .at(-1)
          ?.messages.filter((m) => m.role === 'tool')
          .map((m) => JSON.stringify(m.content)) ?? []
      expect([...ran].sort((a, b) => a.localeCompare(b))).toEqual(['a', 'b'])
      expect(
        results.filter((text) => text.includes('`open_file` failed 2 times in a row')),
      ).toHaveLength(2)
      expect(outcome.status).toBe('finished')
    } finally {
      await server.close()
    }
  })

  it('lets a batch of reads that succeed run together', async () => {
    const steps: ScriptedStep[] = [
      { toolCalls: ['a', 'b', 'c', 'd'].map((path) => ({ name: 'open_file', input: { path } })) },
      { text: 'read them all' },
    ]
    const server = await startScriptedModelServer({ steps })
    let running = 0
    let most = 0
    const tool: CustomTool = {
      name: 'open_file',
      description: 'open a file',
      inputSchema: { type: 'object' },
      handler: async (input) => {
        running += 1
        most = Math.max(most, running)
        await new Promise((resolve) => setTimeout(resolve, 20))
        running -= 1
        return `contents of ${String(input.path)}`
      },
    }
    try {
      const agent = await Agent.create({
        apiKey: 'local',
        model: server.model,
        local: { cwd: process.cwd() },
        tools: [tool],
        plugins: [createToolLoopGuard()],
      })
      const outcome = await (await agent.send('read the files', { maxIterations: 10 })).wait()
      expect(outcome.status).toBe('finished')
      expect(most).toBeGreaterThanOrEqual(2)
    } finally {
      await server.close()
    }
  })
})
