import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { fetchRelayBinary, relayBinaryIn } from 'loopzero-remote/relay'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * OC-127 and OC-128 end to end, with nothing shared but an invite link: a LoopClaw gateway on one
 * internal Docker network, a headless worker on another, and n0's `iroh-relay` (1.5.0, SHA-256
 * pinned) as the only container on both. The gateway's own model points at a closed port, so the
 * answer to a chat turn can only come from the worker's real model. The proof checks that the
 * worker cannot open the gateway's port, that the tunnel runs through the relay, that the answer
 * arrives, and that removing the member ends the worker with the revoked close.
 *
 * Runs only with LOOPCLAW_LIVE=1 and LOOPCLAW_REMOTE_LIVE=1, docker, LOOPCLAW_MODEL and
 * OPENROUTER_API_KEY. The relay binary is fetched once into ~/.loopzero/relay (or
 * LOOPCLAW_REMOTE_LIVE_RELAY_DIR) when it is missing, and its SHA-256 checked.
 */
const ENABLED = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_REMOTE_LIVE === '1'
const APP = fileURLToPath(new URL('../..', import.meta.url))
const REPO = join(APP, '..', '..')
const TSX = import.meta.resolve('tsx')
const IMAGE = process.env.LOOPCLAW_REMOTE_LIVE_IMAGE ?? 'node:22.23.5-bookworm'
const RUN = randomBytes(3).toString('hex')
const NAMES = { gatewayNet: `lz-gw-${RUN}`, workerNet: `lz-wk-${RUN}`, relay: `lz-relay-${RUN}`, gateway: `lz-gateway-${RUN}`, worker: `lz-worker-${RUN}` }
const TOKEN = randomBytes(24).toString('hex')

/**
 * Values reach a container as `-e NAME` with the value in the docker CLI's own environment, so a key
 * never appears in a command line another process can read.
 */
function envFlags(env: Readonly<Record<string, string>>): string[] {
  return Object.keys(env).flatMap((name) => ['-e', name])
}

function docker(args: readonly string[], timeoutMs = 120_000, env: Readonly<Record<string, string>> = {}): { code: number | null; out: string; err: string } {
  const result = spawnSync('docker', [...args], { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, ...env } })
  return { code: result.status, out: result.stdout ?? '', err: result.stderr ?? result.error?.message ?? '' }
}

function mustDocker(args: readonly string[], timeoutMs?: number, env?: Readonly<Record<string, string>>): string {
  const result = docker(args, timeoutMs, env)
  if (result.code !== 0) throw new Error(`docker ${args.slice(0, 3).join(' ')} failed (${String(result.code)}): ${result.err.slice(-2000)}`)
  return result.out
}

/** A long-running `docker exec`, with its output kept. */
function execStreaming(container: string, env: Readonly<Record<string, string>>, argv: readonly string[]): { child: ChildProcess; output: () => string; exited: Promise<number | null> } {
  const child = spawn('docker', ['exec', ...envFlags(env), container, ...argv], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  let output = ''
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  return { child, output: () => output, exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))) }
}

async function waitFor(check: () => boolean, what: string, deadlineMs: number, detail: () => string): Promise<void> {
  const until = Date.now() + deadlineMs
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}\n${detail().slice(-4000)}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

const cli = (args: readonly string[]): string[] => ['node', '--import', TSX, join(APP, 'src', 'cli.ts'), ...args]

/** Runs `node -e <script>` in a container and returns its stdout. */
function nodeIn(container: string, script: string, timeoutMs = 90_000): { code: number | null; out: string; err: string } {
  return docker(['exec', container, 'node', '-e', script], timeoutMs)
}

const scratch: string[] = []
const children: ChildProcess[] = []

afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  for (const name of [NAMES.worker, NAMES.gateway, NAMES.relay]) docker(['rm', '-f', name])
  for (const net of [NAMES.gatewayNet, NAMES.workerNet]) docker(['network', 'rm', net])
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
}, 120_000)

describe.skipIf(!ENABLED)('remote access over two isolated networks', () => {
  it('a worker joined only by invite answers a real-model turn through the relay, and revoking it ends it', { timeout: 900_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL?.trim()
    const key = process.env.OPENROUTER_API_KEY
    if (!model || !key) throw new Error('LOOPCLAW_REMOTE_LIVE=1 needs LOOPCLAW_MODEL and OPENROUTER_API_KEY')
    const relayDir = process.env.LOOPCLAW_REMOTE_LIVE_RELAY_DIR ?? join(homedir(), '.loopzero', 'relay')
    const relayBinary = relayBinaryIn(relayDir) ?? (await fetchRelayBinary({ dir: relayDir }))

    const uid = `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-remote-live-'))
    scratch.push(root)
    for (const dir of ['gateway/state', 'gateway/work', 'gateway/home', 'worker/state', 'worker/work', 'worker/home']) mkdirSync(join(root, dir), { recursive: true })

    mustDocker(['network', 'create', '--internal', NAMES.gatewayNet])
    mustDocker(['network', 'create', '--internal', NAMES.workerNet])
    // The relay is the only container on both networks.
    mustDocker(['run', '-d', '--name', NAMES.relay, '--network', NAMES.gatewayNet, '--network-alias', 'relay', '-v', `${relayBinary}:/usr/local/bin/iroh-relay:ro`, IMAGE, 'iroh-relay', '--dev'])
    mustDocker(['network', 'connect', '--alias', 'relay', NAMES.workerNet, NAMES.relay])

    const repoMount = ['-v', `${REPO}:${REPO}:ro`]
    const relayEnv = { LOOPCLAW_REMOTE_RELAY: 'http://relay:3340', LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP: 'on' }
    const gatewayEnv: Record<string, string> = {
      HOME: '/data/home',
      LOOPCLAW_STATE_DIR: '/data/state',
      LOOPCLAW_WORKSPACE: '/data/work',
      LOOPCLAW_CONTROL_TOKEN: TOKEN,
      LOOPCLAW_PORT: '8787',
      LOOPCLAW_OWNERS: 'telegram:1',
      LOOPCLAW_DM_POLICY: 'open',
      LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_AGENT_WORKERS: 'main=gpu-box',
      LOOPCLAW_REMOTE: 'on',
      ...relayEnv,
      // The gateway's own model is a closed port: an answer can only come from the worker.
      LOOPCLAW_MODEL: 'gw/unreachable',
      LOOPCLAW_PROVIDERS: JSON.stringify([{ name: 'gw', baseUrl: 'http://127.0.0.1:9/v1', keyEnv: 'GATEWAY_MODEL_KEY' }]),
      GATEWAY_MODEL_KEY: 'gateway-key-that-must-not-be-used-0123',
    }
    mustDocker(['run', '-d', '--name', NAMES.gateway, '--network', NAMES.gatewayNet, '--user', uid, ...repoMount, '-v', `${join(root, 'gateway')}:/data`, '-w', '/data/work', ...envFlags(gatewayEnv), IMAGE, 'sleep', 'infinity'], undefined, gatewayEnv)
    // The worker also has a route out, for its model provider; it has none to the gateway's network.
    mustDocker(['run', '-d', '--name', NAMES.worker, '--network', NAMES.workerNet, '--user', uid, ...repoMount, '-v', `${join(root, 'worker')}:/data`, '-w', '/data/work', IMAGE, 'sleep', 'infinity'])
    mustDocker(['network', 'connect', 'bridge', NAMES.worker])

    // The identity, then the gateway.
    const init = docker(['exec', NAMES.gateway, ...cli(['id', 'init'])])
    expect(init.code, init.err).toBe(0)
    expect(init.out.trim()).toMatch(/^LZK1-/)
    const gateway = execStreaming(NAMES.gateway, {}, ['node', '--import', TSX, join(APP, 'src', 'main.ts')])
    children.push(gateway.child)
    await waitFor(() => gateway.output().includes('remote access on'), 'the gateway to start remote access', 180_000, gateway.output)

    // The gateway's address is not reachable from the worker's network.
    const gatewayIp = mustDocker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${NAMES.gatewayNet}").IPAddress}}`, NAMES.gateway]).trim()
    const direct = nodeIn(NAMES.worker, `fetch('http://${gatewayIp}:8787/health', { signal: AbortSignal.timeout(5000) }).then(() => console.log('reached'), () => console.log('unreachable'))`)
    expect(direct.out.trim()).toBe('unreachable')

    const invite = docker(['exec', NAMES.gateway, ...cli(['id', 'invite', '--node', '--label', 'gpu box'])])
    expect(invite.code, invite.err).toBe(0)
    const link = invite.out.trim()
    expect(link).toMatch(/^loopzero-remote:\/\/join#/)

    const workerEnv = { HOME: '/data/home', LOOPCLAW_STATE_DIR: '/data/state', LOOPCLAW_WORKSPACE: '/data/work', LOOPCLAW_MODEL: model, OPENROUTER_API_KEY: key, LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP: 'on' }
    const join_ = execStreaming(NAMES.worker, workerEnv, cli(['worker', 'join', link, '--name', 'gpu-box']))
    children.push(join_.child)
    await waitFor(() => /digits to the owner: \d{6}/.test(join_.output()), 'the worker to show its code', 120_000, join_.output)
    const code = /digits to the owner: (\d{6})/.exec(join_.output())?.[1] ?? ''
    const requestId = /\(request ([0-9a-f]+),/.exec(join_.output())?.[1] ?? ''
    const approved = docker(['exec', NAMES.gateway, ...cli(['id', 'approve', requestId, code])])
    expect(approved.code, approved.err).toBe(0)
    expect(await join_.exited, join_.output()).toBe(0)

    const serve = execStreaming(NAMES.worker, workerEnv, cli(['worker', 'serve']))
    children.push(serve.child)
    await waitFor(() => serve.output().includes('gpu-box is serving turns'), 'the worker to serve', 120_000, serve.output)
    await waitFor(() => gateway.output().includes('worker gpu-box: connected'), 'the gateway to list the worker', 30_000, gateway.output)

    const members = docker(['exec', NAMES.gateway, ...cli(['id', 'members'])])
    // The member carries the label the device gave itself; the invite's label named the invite.
    expect(members.out).toMatch(/node\/node\s+"gpu-box"\s+connected \(relay\)/)
    const memberId = /(m-[0-9a-f]{12})/.exec(members.out)?.[1] ?? ''

    // One chat turn on the synthetic channel, asked from inside the gateway's container.
    const ask = `
      const auth = { authorization: 'Bearer ' + process.env.LOOPCLAW_CONTROL_TOKEN, 'content-type': 'application/json' }
      const base = 'http://127.0.0.1:8787/synthetic'
      const sent = await fetch(base + '/inbound', { method: 'POST', headers: auth, body: JSON.stringify({ chatId: 'chat-1', senderId: 'user-1', text: 'Reply with exactly the word PINEAPPLE.' }) })
      if (sent.status !== 202) { console.log('refused ' + sent.status); process.exit(1) }
      const until = Date.now() + 240000
      for (;;) {
        const page = await (await fetch(base + '/next?after=0&chatId=chat-1&kinds=sent&timeoutMs=30000', { headers: auth })).json()
        if (page.entries.length > 0 || Date.now() > until) { console.log(JSON.stringify(page.entries.map((e) => e.text ?? ''))); break }
      }`
    const answer = nodeIn(NAMES.gateway, `(async () => {${ask}})()`, 300_000)
    expect(answer.out.toUpperCase()).toContain('PINEAPPLE')
    expect(serve.output()).not.toContain('gateway-key-that-must-not-be-used')

    // Removing the member closes its tunnel and revokes its device: `worker serve` ends with 1.
    const revoked = docker(['exec', NAMES.gateway, ...cli(['id', 'revoke', memberId])])
    expect(revoked.code, revoked.err).toBe(0)
    const exit = await Promise.race([serve.exited, new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 60_000))])
    expect(exit, serve.output().slice(-2000)).toBe(1)
    expect(existsSync(join(root, 'worker', 'state', 'remote-device', 'target.json'))).toBe(true)
  })
})
