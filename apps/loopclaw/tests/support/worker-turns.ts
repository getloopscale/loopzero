import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runCli } from '../../src/cli.js'
import { killInstance, type StartedInstance, startInstance, waitForListener, waitForStartLine } from '../live/support/instance-process.js'
import { harness } from './cli-harness.js'

/**
 * A LoopClaw gateway and a paired LoopClaw worker as two processes on loopback, for worker turn
 * dispatch (OC-134): the gateway started from source with `LOOPCLAW_AGENT_WORKERS`, the worker
 * paired through the real flow (`devices code`, `worker pair`, `devices approve`) and running
 * `worker serve`. Every wait is a condition with a deadline.
 */
const APP = fileURLToPath(new URL('../..', import.meta.url))
const TSX_LOADER = import.meta.resolve('tsx')

export interface WorkerProcess {
  readonly child: ChildProcess
  readonly output: () => string
  readonly exited: Promise<number | null>
}

/** Polls `check` until it holds or the deadline passes; the error carries `detail()`. */
export async function waitFor(check: () => boolean, what: string, deadlineMs: number, detail: () => string): Promise<void> {
  const until = Date.now() + deadlineMs
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}\n${detail()}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** A CLI command run in this process with `env` added to a scratch environment. */
export async function cli(args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; out: string; err: string }> {
  const run = harness()
  Object.assign(run.io.env, env)
  const code = await runCli([...args], run.io)
  return { code, out: run.stdout(), err: run.stderr() }
}

function spawnWorker(env: Readonly<Record<string, string>>, home: string): WorkerProcess {
  const child = spawn(process.execPath, ['--import', TSX_LOADER, join(APP, 'src', 'cli.ts'), 'worker', 'serve'], {
    cwd: home,
    env: { PATH: process.env.PATH ?? '', HOME: home, XDG_CONFIG_HOME: join(home, 'config'), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  return { child, output: () => output, exited }
}

export interface PlacedWorker {
  readonly gateway: StartedInstance
  readonly worker: WorkerProcess
  /** The worker's device id, for `devices revoke`. */
  readonly deviceId: string
  /** The owner's CLI settings for this gateway. */
  readonly owner: Readonly<Record<string, string>>
  /** The worker's state directory, where `worker.log` is written. */
  readonly workerState: string
  /** One message on the synthetic platform's `chat-1`, and the bot's sent text after `after`. */
  ask(text: string, after: number): Promise<{ text: string; last: number }>
  /** Stops both processes. */
  stop(): Promise<void>
}

export interface PlacedWorkerOptions {
  readonly root: string
  /** The gateway's model settings; `LOOPCLAW_AGENT_WORKERS=main=gpu-box` and the rest are added. */
  readonly gatewayEnv: Readonly<Record<string, string>>
  /** The worker's model settings: its own model, provider and key. */
  readonly workerEnv: Readonly<Record<string, string>>
  /** The model the worker reports serving, as its start line names it. */
  readonly workerModel: string
  readonly startDeadlineMs?: number
  /** How long `ask` waits for the bot's answer. Default 60_000 ms. */
  readonly answerDeadlineMs?: number
}

export async function startPlacedWorker(options: PlacedWorkerOptions): Promise<PlacedWorker> {
  const { root } = options
  const workerState = join(root, 'worker-state')
  for (const dir of ['worker-state', 'worker-workspace', 'worker-home']) mkdirSync(join(root, dir), { recursive: true })
  const gateway = await startInstance({
    profile: 'gateway',
    home: root,
    cwd: root,
    argv: ['--import', TSX_LOADER, join(APP, 'src', 'main.ts')],
    env: {
      // The profile gives the gateway its own state directory (where devices.json lives) and workspace.
      XDG_CONFIG_HOME: join(root, 'config'),
      LOOPCLAW_OWNERS: 'telegram:1',
      LOOPCLAW_DM_POLICY: 'open',
      LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_AGENT_WORKERS: 'main=gpu-box',
      ...options.gatewayEnv,
    },
  })
  let worker: WorkerProcess | undefined
  const stop = async (): Promise<void> => {
    if (worker !== undefined && worker.child.exitCode === null) {
      worker.child.kill('SIGKILL')
      await worker.exited
    }
    await killInstance(gateway.child)
  }
  try {
    try {
      await waitForStartLine(gateway, 'gateway', options.startDeadlineMs ?? 120_000)
      await waitForListener(gateway.child, gateway.port, 'gateway', 60_000)
    } catch (error) {
      throw new Error(`${(error as Error).message}\n${gateway.output()}`, { cause: error })
    }
    const owner = { LOOPCLAW_CONTROL_TOKEN: gateway.token, LOOPCLAW_PORT: String(gateway.port) }
    const workerEnv = { LOOPCLAW_STATE_DIR: workerState, LOOPCLAW_WORKSPACE: join(root, 'worker-workspace'), ...options.workerEnv }

    // The real pairing flow: a setup code from the owner, redeemed by the worker, approved by the owner.
    const code = await cli(['devices', 'code'], owner)
    if (code.code !== 0) throw new Error(`devices code failed: ${code.err}`)
    const pair = await cli(['worker', 'pair', `http://127.0.0.1:${String(gateway.port)}`, code.out.trim(), '--name', 'gpu-box'], workerEnv)
    if (pair.code !== 0) throw new Error(`worker pair failed: ${pair.err}`)
    const pending = await cli(['devices', 'pending'], owner)
    const deviceId = pending.out.trim().split(/\s+/)[0] ?? ''
    if (!pending.out.includes('gpu-box')) throw new Error(`the gateway lists no pending gpu-box: ${pending.out}`)
    const approve = await cli(['devices', 'approve', deviceId], owner)
    if (approve.code !== 0) throw new Error(`devices approve failed: ${approve.err}`)

    const started = spawnWorker(workerEnv, join(root, 'worker-home'))
    worker = started
    await waitFor(() => started.output().includes(`gpu-box is serving turns on ${options.workerModel}`), 'the worker to connect', 60_000, started.output)
    await waitFor(() => gateway.output().includes('worker gpu-box: connected'), 'the gateway to list the worker', 10_000, gateway.output)

    const synthetic = `http://127.0.0.1:${String(gateway.port)}/synthetic`
    const auth = { authorization: `Bearer ${gateway.token}`, 'content-type': 'application/json' }
    return {
      gateway,
      worker: started,
      deviceId,
      owner,
      workerState,
      stop,
      async ask(text, after) {
        const sent = await fetch(`${synthetic}/inbound`, { method: 'POST', headers: auth, body: JSON.stringify({ chatId: 'chat-1', senderId: 'user-1', text }) })
        if (sent.status !== 202) throw new Error(`the synthetic channel refused the message: HTTP ${String(sent.status)}`)
        // A local model can take longer than one wait of the route: ask again until the bot sent something.
        const until = Date.now() + (options.answerDeadlineMs ?? 60_000)
        for (;;) {
          const next = await fetch(`${synthetic}/next?after=${String(after)}&chatId=chat-1&kinds=sent&timeoutMs=30000`, { headers: auth })
          const page = (await next.json()) as { entries: { text?: string }[]; last: number }
          if (page.entries.length > 0 || Date.now() > until) {
            return { text: page.entries.map((entry) => entry.text ?? '').join('\n'), last: page.last }
          }
        }
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}
