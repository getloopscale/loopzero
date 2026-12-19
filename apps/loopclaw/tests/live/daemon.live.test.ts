import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { loadConfiguration } from '../../src/config-file.js'
import { type DaemonIo, daemonInstall, daemonUninstall } from '../../src/daemon.js'
import { runCommand } from '../../src/run-command.js'
import { onboard } from '../../src/onboard.js'
import { type ControlTurn, runControlTurn } from './support/control-turn.js'
import { platformService } from './support/platform-service.js'
import { ACCESS_TOKEN_SHAPE, copySubscriptionLogin, isSubscriptionModel, requireLiveModel } from './support/live-model.js'

/**
 * OC-32 against a real model (B-374, T3.2; B-692): this host's real login service (a `systemd --user`
 * unit, a launchd agent or a Task Scheduler task), installed by
 * `daemonInstall` from a file `onboard` wrote, answers one `/control` turn and is uninstalled. It
 * runs only with LOOPCLAW_LIVE=1, the model's credential and a built entry: `pnpm --filter loopclaw
 * run build`. Each run uses a fresh profile `t<6 hex>`, so the unit, `~/.loopzero/profiles/<profile>`
 * and the port are its own; `afterEach` removes all three even when the test fails.
 *
 * On a ChatGPT login (`LOOPCLAW_MODEL=openai-chatgpt/<model>`, as the CI job runs) the profile owns
 * `LOOPZERO_AUTH_HOME`, so the login, stripped of its refresh token, is copied into the profile's
 * directory, and onboarding is given the keyless placeholder the product itself uses on that route.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const APP_DIR = fileURLToPath(new URL('../..', import.meta.url))
const ENTRY = join(APP_DIR, 'dist', 'main.js')
const HOME = homedir()

/** An OpenRouter API id needs the `openrouter/` prefix to route it there; a subscription id is the SDK's own route. */
function sdkModel(id: string): string {
  return id.startsWith('openrouter/') || id.startsWith('openai-chatgpt/') ? id : `openrouter/${id}`
}

/**
 * The model the refused-key check runs on. A subscription route reads its login, not the key, so the
 * check that a refused key ends the turn needs a keyed route: OpenRouter, which answers 401 to any
 * key it does not know, before the model is looked at.
 */
function refusedKeyModel(): string {
  return isSubscriptionModel() ? 'openrouter/openai/gpt-5-mini' : sdkModel(process.env.LOOPCLAW_MODEL!)
}
const SERVICE = platformService(process.platform)

interface Run {
  readonly profile: string
  readonly dir: string
  readonly io: DaemonIo
  readonly output: () => string
}

let run: Run | undefined

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (address === null || typeof address === 'string') throw new Error('no port from a socket bound to 0')
  return address.port
}

/** A scratch configuration file for a fresh profile, onboarded with `key` on `model`, and the io to install it. */
async function prepare(key: string, model: string): Promise<{ port: number; token: string }> {
  const profile = `t${randomBytes(3).toString('hex')}`
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-daemon-live-'))
  let output = ''
  const sink = new PassThrough()
  sink.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const env: NodeJS.ProcessEnv = { LOOPCLAW_CONFIG: join(dir, 'loopclaw.env'), LOOPCLAW_PROFILE: profile, LIVE_KEY: key, USER: process.env.USER, USERNAME: process.env.USERNAME, USERDOMAIN: process.env.USERDOMAIN }
  const io: DaemonIo = { env, homeDir: HOME, cwd: dir, platform: process.platform, nodePath: process.execPath, entry: ENTRY, uid: process.getuid?.(), stdout: sink, stderr: sink }
  run = { profile, dir, io, output: () => output }
  const port = await freePort()
  await onboard(
    { yes: true, force: false, model, apiKeyEnv: 'LIVE_KEY', port: String(port), owners: 'telegram:owner' },
    { env, homeDir: HOME, stdin: new PassThrough(), stdout: sink, isTTY: false },
  )
  // `onboard` always writes LOOPCLAW_WORKSPACE, which a profile refuses to share a start with
  // (`instance.ts`, PROFILE_OWNED); the profile owns the workspace, so the line goes.
  const file = env.LOOPCLAW_CONFIG!
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((line) => !line.startsWith('LOOPCLAW_WORKSPACE=')).join('\n'), { mode: 0o600 })
  const written: NodeJS.ProcessEnv = { LOOPCLAW_CONFIG: env.LOOPCLAW_CONFIG }
  loadConfiguration(written, HOME)
  return { port, token: written.LOOPCLAW_CONTROL_TOKEN! }
}

async function waitForHealth(port: number, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs
  for (;;) {
    const status = await fetch(`http://127.0.0.1:${port}/health`).then(
      (response) => response.status,
      () => 0,
    )
    if (status === 200) return
    if (Date.now() > deadline) throw new Error(`GET /health on ${port} did not answer 200 within ${deadlineMs} ms: ${serviceLog()}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

function serviceLog(): string {
  return run === undefined ? '' : SERVICE.log(`loopclaw-${run.profile}`)
}

/** Installs the unit and runs one turn; the turn's deadline counts from the moment `enable --now` returned. */
async function installAndTurn(port: number, token: string): Promise<ControlTurn & { sinceStartMs: number }> {
  expect(await daemonInstall(run!.io, runCommand), run!.output()).toBe(0)
  const startedAt = Date.now()
  await waitForHealth(port, 30_000)
  const turn = await runControlTurn(port, token, 'Reply with the single word: pong', 60_000 - (Date.now() - startedAt))
  return { ...turn, sinceStartMs: Date.now() - startedAt }
}

function expectAbsent(secret: string, what: string, captured: Record<string, string>): void {
  for (const [source, text] of Object.entries(captured)) {
    expect(text.includes(secret), `${what} appeared in ${source}`).toBe(false)
  }
}

afterEach(async () => {
  const current = run
  run = undefined
  if (current === undefined) return
  try {
    expect(await daemonUninstall(current.io, runCommand), current.output()).toBe(0)
    expect(await SERVICE.definitionExists(`loopclaw-${current.profile}`)).toBe(false)
    expect(await SERVICE.isRunning(`loopclaw-${current.profile}`)).toBe(false)
  } finally {
    rmSync(join(HOME, '.loopzero', 'profiles', current.profile), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    })
    rmSync(current.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}, 30_000)

describe.skipIf(!LIVE)('LoopClaw as a platform service against a real model', () => {
  it('the platform service answers a real-model turn and uninstalls cleanly', { timeout: 120_000 }, async () => {
    const credentials = requireLiveModel()
    if (!existsSync(ENTRY)) throw new Error(`${ENTRY} is missing: run pnpm --filter loopclaw run build`)
    const { port, token } = await prepare(credentials.apiKey, sdkModel(credentials.model))
    if (credentials.kind === 'subscription') copySubscriptionLogin(join(HOME, '.loopzero', 'profiles', run!.profile))

    const turn = await installAndTurn(port, token)

    expect(turn.status, `${JSON.stringify(turn.frames)}\n${serviceLog()}`).toBe('finished')
    expect(turn.text.trim().length).toBeGreaterThan(0)
    expect(turn.sinceStartMs).toBeLessThan(60_000)
    const captured = { 'command output': run!.output(), log: serviceLog(), turn: JSON.stringify(turn.frames) }
    // On a subscription the key is a placeholder, and what must stay out is the login's token.
    if (credentials.kind === 'key') expectAbsent(credentials.apiKey, 'the model key', captured)
    else for (const [source, text] of Object.entries(captured)) expect(ACCESS_TOKEN_SHAPE.test(text), `an access token appeared in ${source}`).toBe(false)
    expectAbsent(token, 'the control token', captured)
  })

  it('a key the provider refuses ends the turn with the provider error', { timeout: 120_000 }, async () => {
    if (!process.env.LOOPCLAW_MODEL) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
    if (!existsSync(ENTRY)) throw new Error(`${ENTRY} is missing: run pnpm --filter loopclaw run build`)
    const invalid = 'sk-or-v1-invalid-loopclaw-check'
    const { port, token } = await prepare(invalid, refusedKeyModel())

    const turn = await installAndTurn(port, token)
    const log = serviceLog()

    expect(turn.status).not.toBe('finished')
    expect(`${turn.error}\n${log}`).toMatch(/401|unauthori[sz]ed|invalid/i)
    expectAbsent(invalid, 'the invalid key', { 'command output': run!.output(), log: log, turn: JSON.stringify(turn.frames) })
  })
})
