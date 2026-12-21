/**
 * Durable turns under a server: SIGTERM while a served agent turn is running.
 *
 * Within the drain deadline the turn ends and the process exits 0. Past it, the process still exits
 * 0, the turn's lease is left to end, and a second process (this test) continues the turn from its
 * last step through the recovery worker's own pass.
 *
 * Nothing is mocked: the served process runs the real `mountAgent` and `installGracefulShutdown`
 * from source, the real `loopzero-sdk` runs the loop against an OpenAI-compatible server on loopback,
 * and both processes share the lease and session directories, as two processes of one app do.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import {
  recoverAgentTurns,
  resolveDurableTurns,
} from '../../packages/loopzero/src/server/agent/agent-run-recovery.js'

const API_KEY = `sk-${'x'.repeat(20)}`
const ROOT = resolve(import.meta.dirname, '../..')
const source = (path: string): string => pathToFileURL(resolve(ROOT, path)).href

function chunk(delta: object, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

/** Step n calls `count` with n for n of 1 and 2; step 3 answers in text. */
function reply(step: number): string {
  if (step <= 2) {
    const call = {
      index: 0,
      id: `call_${String(step)}`,
      type: 'function',
      function: { name: 'count', arguments: JSON.stringify({ n: step }) },
    }
    return `${chunk({ role: 'assistant', tool_calls: [call] }, null)}${chunk({}, 'tool_calls')}data: [DONE]\n\n`
  }
  return `${chunk({ role: 'assistant', content: 'counted to two' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`
}

/** What the model stub does with step 2: answer it, or hold it until the test lets it go. */
const model = {
  holdStepTwo: false,
  held: undefined as ServerResponse | undefined,
  onHeld: (): void => undefined,
  finalAnswers: 0,
  /** Answer every request with a 400, as a provider that refuses the call does. */
  refuse: false,
}

function modelStub(): Server {
  return createServer((req, res) => {
    let raw = ''
    req.on('data', (data: Buffer) => (raw += data.toString()))
    req.on('end', () => {
      const body = JSON.parse(raw) as { messages: { role: string }[] }
      const step = body.messages.filter((m) => m.role === 'tool').length + 1
      if (model.refuse) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'the stub refuses this call' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (step === 2 && model.holdStepTwo) {
        model.held = res
        model.onHeld()
        return
      }
      if (step === 3) model.finalAnswers++
      res.end(reply(step))
    })
  })
}

/** The served process: one agent, a turn started over the route, and the `loopzero start` shutdown. */
function servedProcessScript(dir: string, drainTimeoutMs: number): string {
  return `
    import ${JSON.stringify(source('packages/loopzero/node_modules/reflect-metadata/Reflect.js'))}
    import { createServer } from 'node:http'
    import { mountAgent } from ${JSON.stringify(source('packages/loopzero/src/server/agent/mount-agent.ts'))}
    import { durableTurnsFor, resolveDurableTurns } from ${JSON.stringify(source('packages/loopzero/src/server/agent/agent-run-recovery.ts'))}
    import { installGracefulShutdown } from ${JSON.stringify(source('packages/loopzero/src/cli/commands/start/graceful-shutdown.ts'))}
    import { app } from ${JSON.stringify(pathToFileURL(join(dir, 'app.mts')).href)}

    const durable = await resolveDurableTurns({ leaseMs: 1000, drainTimeoutMs: ${String(drainTimeoutMs)} }, ${JSON.stringify(dir)})
    const server = createServer()
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    installGracefulShutdown(server, async () => {}, { agentRunsDrainTimeoutMs: durable.drainTimeoutMs })
    const response = await mountAgent(
      app(),
      new Request('http://x/api/agents/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'count to two', sessionId: 'session-1' }),
      }),
      ${JSON.stringify(API_KEY)},
      { agentName: 'chat', csrfMode: 'off', projectRoot: ${JSON.stringify(dir)}, ...durableTurnsFor(durable, 'chat') },
    )
    process.stdout.write('started\\n')
    void response.text()
  `
}

/** The agent module both processes load: `count` logs each run to `ran.log`. */
function appModule(dir: string): string {
  return `
    import { appendFileSync } from 'node:fs'
    import { defineAgent } from ${JSON.stringify(source('packages/agents/src/bridge/define-agent.ts'))}
    export const app = () => ({
      default: defineAgent({
        model: 'openai/stub',
        system: 'count',
        tools: [
          {
            name: 'count',
            description: 'Count one more',
            inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
            handler: (input) => {
              appendFileSync(${JSON.stringify(join(dir, 'ran.log'))}, 'ran ' + input.n + '\\n')
              return 'counted ' + input.n
            },
          },
        ],
      }),
    })
  `
}

/** The agent `appModule` writes, built here: the recovering process is this one. */
function countingAgent(dir: string): unknown {
  return defineAgent({
    model: 'openai/stub',
    system: 'count',
    tools: [
      {
        name: 'count',
        description: 'Count one more',
        inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
        handler: (input: Record<string, unknown>) => {
          appendFileSync(join(dir, 'ran.log'), `ran ${String(input.n)}\n`)
          return `counted ${String(input.n)}`
        },
      },
    ],
  })
}

const stub = modelStub()
const dirs: string[] = []
let stubUrl = ''

beforeAll(async () => {
  await new Promise<void>((done) => stub.listen(0, '127.0.0.1', done))
  stubUrl = `http://127.0.0.1:${String((stub.address() as AddressInfo).port)}/v1`
  vi.stubEnv('OPENAI_API_KEY', API_KEY)
  vi.stubEnv('OPENAI_API_BASE_URL', stubUrl)
})
afterAll(() => {
  stub.closeAllConnections()
  stub.close()
  vi.unstubAllEnvs()
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

interface Served {
  readonly dir: string
  readonly exited: Promise<number | null>
  readonly child: ChildProcess
}

/** The environment of a child process: the model stub, the app's state, and no real key. */
function childEnv(dir: string): NodeJS.ProcessEnv {
  const hidden = new Set(['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY', 'ANTHROPIC_API_KEY'])
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !hidden.has(key))),
    OPENAI_API_KEY: API_KEY,
    OPENAI_API_BASE_URL: stubUrl,
    LOOPZERO_STATE_DIR: join(dir, 'state'),
  }
}

/** Start the served process and resolve once its turn is waiting on step 2 of the model. */
async function serveUntilStepTwo(drainTimeoutMs: number): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), 'served-turn-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'app.mts'), appModule(dir))
  writeFileSync(join(dir, 'served.mts'), servedProcessScript(dir, drainTimeoutMs))
  model.holdStepTwo = true
  const held = new Promise<void>((done) => {
    model.onHeld = done
  })
  const env = childEnv(dir)
  const child = spawn(
    process.execPath,
    ['--import', source('node_modules/tsx/dist/loader.mjs'), join(dir, 'served.mts')],
    { cwd: dir, env, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)))
  await Promise.race([
    held,
    exited.then((code) => {
      throw new Error(`the served process exited ${String(code)} before step 2`)
    }),
  ])
  return { dir, exited, child }
}

/** Two processes' recovery passes over the same stopped turn, as two hosts woken together run them. */
async function recoverTwice(dir: string): Promise<string[]> {
  const pass = async (): Promise<string[]> => {
    const script = `
      import ${JSON.stringify(source('packages/loopzero/node_modules/reflect-metadata/Reflect.js'))}
      import { recoverAgentTurns, resolveDurableTurns } from ${JSON.stringify(source('packages/loopzero/src/server/agent/agent-run-recovery.ts'))}
      import { app } from ${JSON.stringify(pathToFileURL(join(dir, 'app.mts')).href)}
      const durableTurns = await resolveDurableTurns({ leaseMs: 1000 }, ${JSON.stringify(dir)})
      const turns = await recoverAgentTurns({
        agents: [{ name: 'chat', filePath: 'app.mts', agentPath: '/api/agents/chat' }],
        loadModule: () => Promise.resolve(app()),
        projectRoot: ${JSON.stringify(dir)},
        durableTurns,
      })
      process.stdout.write(JSON.stringify(turns.map((t) => t.outcome + (t.error ? ': ' + t.error : ''))))
    `
    const file = join(dir, `recover-${String(Math.random()).slice(2)}.mts`)
    writeFileSync(file, script)
    const child = spawn(
      process.execPath,
      ['--import', source('node_modules/tsx/dist/loader.mjs'), file],
      { cwd: dir, env: childEnv(dir), stdio: ['ignore', 'pipe', 'inherit'] },
    )
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    await new Promise((done) => child.once('exit', done))
    return JSON.parse(out || '[]') as string[]
  }
  const [a, b] = await Promise.all([pass(), pass()])
  return [...a, ...b].sort((x, y) => x.localeCompare(y))
}

describe('a served agent turn when the process gets SIGTERM', () => {
  it('ends within the drain deadline, and the process exits 0', async () => {
    const served = await serveUntilStepTwo(30_000)

    served.child.kill('SIGTERM')
    await new Promise((r) => setTimeout(r, 500))
    model.holdStepTwo = false
    model.held?.end(reply(2))
    const finalsBefore = model.finalAnswers

    expect(await served.exited).toBe(0)
    expect(model.finalAnswers).toBe(finalsBefore + 1)
    expect(readFileSync(join(served.dir, 'ran.log'), 'utf8')).toBe('ran 1\nran 2\n')
  }, 60_000)

  it('is continued by another process when the deadline passes', async () => {
    const served = await serveUntilStepTwo(500)

    served.child.kill('SIGTERM')
    expect(await served.exited).toBe(0)
    model.holdStepTwo = false
    model.held?.destroy()
    // The lease lasted one second from its last renewal; past that the turn reads as stopped.
    await new Promise((r) => setTimeout(r, 1_500))
    vi.stubEnv('LOOPZERO_STATE_DIR', join(served.dir, 'state'))
    const previousCwd = process.cwd()
    process.chdir(served.dir)
    try {
      const durableTurns = await resolveDurableTurns({ leaseMs: 1000 }, served.dir)
      if (durableTurns === undefined) throw new Error('durable turns are on by default')
      const finalsBefore = model.finalAnswers

      const recovered = await recoverAgentTurns({
        agents: [
          { name: 'chat', filePath: join(served.dir, 'app.mts'), agentPath: '/api/agents/chat' },
        ],
        loadModule: () => Promise.resolve({ default: countingAgent(served.dir) }),
        projectRoot: served.dir,
        durableTurns,
      })

      expect(recovered).toEqual([
        { agentName: 'chat', sessionId: 'session-1', outcome: 'continued' },
      ])
      expect(model.finalAnswers).toBe(finalsBefore + 1)
      expect(readFileSync(join(served.dir, 'ran.log'), 'utf8')).toBe('ran 1\nran 2\n')
      expect(await durableTurns.leasesFor('chat').expired()).toEqual([])
    } finally {
      process.chdir(previousCwd)
      vi.stubEnv('LOOPZERO_STATE_DIR', '')
    }
  }, 60_000)

  it('is continued by one of two processes that recover it at once', async () => {
    const served = await serveUntilStepTwo(500)
    served.child.kill('SIGTERM')
    expect(await served.exited).toBe(0)
    model.holdStepTwo = false
    model.held?.destroy()
    await new Promise((r) => setTimeout(r, 1_500))
    const finalsBefore = model.finalAnswers

    const outcomes = await recoverTwice(served.dir)

    // The second either finds the lease taken already (nothing to report) or loses the takeover.
    expect(outcomes.filter((o) => o === 'continued')).toHaveLength(1)
    expect(outcomes.filter((o) => o !== 'continued' && o !== 'taken')).toEqual([])
    expect(model.finalAnswers).toBe(finalsBefore + 1)
    expect(readFileSync(join(served.dir, 'ran.log'), 'utf8')).toBe('ran 1\nran 2\n')
  }, 60_000)

  it('reports a recovered turn that failed midway as failed', async () => {
    const served = await serveUntilStepTwo(500)
    served.child.kill('SIGTERM')
    expect(await served.exited).toBe(0)
    model.holdStepTwo = false
    model.held?.destroy()
    await new Promise((r) => setTimeout(r, 1_500))
    vi.stubEnv('LOOPZERO_STATE_DIR', join(served.dir, 'state'))
    const previousCwd = process.cwd()
    process.chdir(served.dir)
    model.refuse = true
    try {
      const durableTurns = await resolveDurableTurns({ leaseMs: 1000 }, served.dir)
      if (durableTurns === undefined) throw new Error('durable turns are on by default')

      const recovered = await recoverAgentTurns({
        agents: [
          { name: 'chat', filePath: join(served.dir, 'app.mts'), agentPath: '/api/agents/chat' },
        ],
        loadModule: () => Promise.resolve({ default: countingAgent(served.dir) }),
        projectRoot: served.dir,
        durableTurns,
      })

      expect(recovered).toMatchObject([
        { agentName: 'chat', sessionId: 'session-1', outcome: 'failed' },
      ])
    } finally {
      model.refuse = false
      process.chdir(previousCwd)
      vi.stubEnv('LOOPZERO_STATE_DIR', '')
    }
  }, 60_000)
})
