import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
 * arrives, that a rebind reaches the connected worker over the tunnel (it follows the new key and
 * answers again with no notice handed over), and that removing the member ends the worker with the
 * revoked close. Then the gateway restarts on the real model and a viewer joins from the other
 * network: it watches the owner's turn and its answer, and its chat and HTTP writes are refused.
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
const NAMES = { gatewayNet: `lz-gw-${RUN}`, workerNet: `lz-wk-${RUN}`, gatewayOut: `lz-gwout-${RUN}`, relay: `lz-relay-${RUN}`, gateway: `lz-gateway-${RUN}`, worker: `lz-worker-${RUN}` }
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
const WS_MODULE = join(APP, 'node_modules', 'ws', 'index.js')

/** One channel turn on the synthetic channel, asked from inside the gateway's container; returns the replies. */
function syntheticTurn(chatId: string, text: string): string {
  const ask = `
    const auth = { authorization: 'Bearer ' + process.env.LOOPCLAW_CONTROL_TOKEN, 'content-type': 'application/json' }
    const base = 'http://127.0.0.1:8787/synthetic'
    const sent = await fetch(base + '/inbound', { method: 'POST', headers: auth, body: JSON.stringify({ chatId: ${JSON.stringify(chatId)}, senderId: 'user-1', text: ${JSON.stringify(text)} }) })
    if (sent.status !== 202) { console.log('refused ' + sent.status); process.exit(1) }
    const until = Date.now() + 240000
    for (;;) {
      const page = await (await fetch(base + '/next?after=0&chatId=${chatId}&kinds=sent&timeoutMs=30000', { headers: auth })).json()
      if (page.entries.length > 0 || Date.now() > until) { console.log(JSON.stringify(page.entries.map((e) => e.text ?? ''))); break }
    }`
  return nodeIn(NAMES.gateway, `(async () => {${ask}})()`, 300_000).out
}

/** Occurrences of \`needle\` in \`text\`. */
const count = (text: string, needle: string): number => text.split(needle).length - 1

/** Runs `node -e <script>` in a container and returns its stdout. */
function nodeIn(container: string, script: string, timeoutMs = 90_000): { code: number | null; out: string; err: string } {
  return docker(['exec', container, 'node', '-e', script], timeoutMs)
}

const scratch: string[] = []
const children: ChildProcess[] = []

afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  for (const name of [NAMES.worker, NAMES.gateway, NAMES.relay]) docker(['rm', '-f', name])
  for (const net of [NAMES.gatewayNet, NAMES.workerNet, NAMES.gatewayOut]) docker(['network', 'rm', net])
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
    expect(syntheticTurn('chat-1', 'Reply with exactly the word PINEAPPLE.').toUpperCase()).toContain('PINEAPPLE')
    expect(serve.output()).not.toContain('gateway-key-that-must-not-be-used')

    // A rebind on the gateway reaches the connected worker over the tunnel: it follows the new key.
    writeFileSync(join(root, 'gateway', 'kit'), `${init.out.trim()}\n`, { mode: 0o600 })
    const targetFile = join(root, 'worker', 'state', 'remote-device', 'target.json')
    const keyBefore = (JSON.parse(readFileSync(targetFile, 'utf8')) as { binding: { body: { server_key: string } } }).binding.body.server_key
    const rebind = docker(['exec', NAMES.gateway, ...cli(['id', 'rebind', '--kit-file', '/data/kit'])])
    expect(rebind.code, rebind.err).toBe(0)
    expect(rebind.out.trim()).toMatch(/^loopzero-remote:\/\/retarget#/)
    expect(rebind.err).toContain('1 connected devices followed it now')
    const moved = JSON.parse(readFileSync(targetFile, 'utf8')) as { binding: { body: { server_key: string; binding_seq: number } } }
    expect(moved.binding.body.binding_seq).toBe(2)
    expect(moved.binding.body.server_key).not.toBe(keyBefore)
    await waitFor(() => serve.output().includes('the instance moved to a new key (binding 2)'), 'the worker to report the move', 30_000, serve.output)
    await waitFor(() => count(gateway.output(), 'worker gpu-box: connected') >= 2, 'the worker to reconnect on the new key', 120_000, gateway.output)
    expect(syntheticTurn('chat-2', 'Reply with exactly the word MANGO.').toUpperCase()).toContain('MANGO')
    expect(docker(['exec', NAMES.gateway, ...cli(['id', 'members'])]).out).toMatch(/node\/node\s+"gpu-box"\s+connected \(relay\)/)

    // Removing the member closes its tunnel and revokes its device: `worker serve` ends with 1.
    const revoked = docker(['exec', NAMES.gateway, ...cli(['id', 'revoke', memberId])])
    expect(revoked.code, revoked.err).toBe(0)
    const exit = await Promise.race([serve.exited, new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 60_000))])
    expect(exit, serve.output().slice(-2000)).toBe(1)
    expect(existsSync(join(root, 'worker', 'state', 'remote-device', 'target.json'))).toBe(true)

    // The gateway restarts on the real model, so a control turn has an answer for a viewer to watch.
    // The running gateway names its process after the instance (`process.title`), `loopclaw` here.
    const stopped = docker(['exec', NAMES.gateway, 'pkill', '-TERM', '-x', 'loopclaw'])
    expect(stopped.code, stopped.err).toBe(0)
    const ended = await Promise.race([gateway.exited.then(() => 'ended'), new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 120_000))])
    expect(ended, gateway.output().slice(-3000)).toBe('ended')
    await waitFor(() => docker(['exec', NAMES.gateway, 'pgrep', '-x', 'loopclaw']).code === 1, 'the first gateway process to be gone', 60_000, gateway.output)
    // The gateway now needs a route to its model provider: a network of its own, which the worker
    // (on the default bridge) cannot reach, so the viewer still comes in through the relay.
    mustDocker(['network', 'create', NAMES.gatewayOut])
    mustDocker(['network', 'connect', NAMES.gatewayOut, NAMES.gateway])
    const outIp = mustDocker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${NAMES.gatewayOut}").IPAddress}}`, NAMES.gateway]).trim()
    const reach = nodeIn(NAMES.worker, `fetch('http://${outIp}:8787/health', { signal: AbortSignal.timeout(5000) }).then(() => console.log('reached'), () => console.log('unreachable'))`)
    expect(reach.out.trim()).toBe('unreachable')
    // `main` no longer runs on the revoked worker: a blank placement keeps every turn here.
    const ownerModel = { LOOPCLAW_MODEL: model, OPENROUTER_API_KEY: key, LOOPCLAW_AGENT_WORKERS: '' }
    const second = execStreaming(NAMES.gateway, ownerModel, ['node', '--import', TSX, join(APP, 'src', 'main.ts')])
    children.push(second.child)
    await waitFor(() => second.output().includes('remote access on'), 'the gateway to start again', 180_000, second.output)

    // A viewer joins from the worker's network, with a state of its own.
    const viewerInvite = docker(['exec', NAMES.gateway, ...cli(['id', 'invite', '--role', 'viewer', '--label', 'tablet'])])
    expect(viewerInvite.code, viewerInvite.err).toBe(0)
    const viewerEnv = { HOME: '/data/home', LOOPCLAW_STATE_DIR: '/data/viewer-state', LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP: 'on' }
    const viewerJoin = execStreaming(NAMES.worker, viewerEnv, cli(['id', 'join', viewerInvite.out.trim(), '--label', 'tablet']))
    children.push(viewerJoin.child)
    await waitFor(() => /digits to the owner: \d{6}/.test(viewerJoin.output()), 'the viewer to show its code', 120_000, viewerJoin.output)
    const viewerCode = /digits to the owner: (\d{6})/.exec(viewerJoin.output())?.[1] ?? ''
    const viewerRequest = /\(request ([0-9a-f]+),/.exec(viewerJoin.output())?.[1] ?? ''
    expect(docker(['exec', NAMES.gateway, ...cli(['id', 'approve', viewerRequest, viewerCode])]).code).toBe(0)
    expect(await viewerJoin.exited, viewerJoin.output()).toBe(0)
    expect(viewerJoin.output()).toContain('/viewer)')

    const connect = execStreaming(NAMES.worker, viewerEnv, cli(['id', 'connect']))
    children.push(connect.child)
    await waitFor(() => /LOOPCLAW_PORT=\d+/.test(connect.output()), 'the viewer forward', 60_000, connect.output)
    const viewerPort = /LOOPCLAW_PORT=(\d+)/.exec(connect.output())?.[1] ?? ''

    // The viewer watches, and tries to chat and to write over HTTP, all through its forward.
    const watcher = execStreaming(NAMES.worker, {}, ['node', '--input-type=module', '-e', `
      const { default: WebSocket } = await import(${JSON.stringify(WS_MODULE)})
      const { readFileSync } = await import('node:fs')
      const credential = JSON.parse(readFileSync('/data/viewer-state/remote-device/target.json', 'utf8')).credential
      const base = 'http://127.0.0.1:${viewerPort}'
      const auth = { authorization: 'Bearer ' + credential }
      const write = await fetch(base + '/control/remote/invites', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })
      console.log('http write: ' + write.status + ' ' + (await write.json()).error)
      const socket = new WebSocket('ws://127.0.0.1:${viewerPort}/control', { headers: auth })
      await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
      const refused = new Promise((resolve) => socket.once('message', (data) => resolve(JSON.parse(String(data)).code)))
      socket.send(JSON.stringify({ type: 'chat', message: 'Reply with the word VIEWERWROTE.' }))
      console.log('socket chat: ' + (await refused))
      socket.close()
      const stream = await fetch(base + '/control/watch/events', { headers: auth })
      console.log('watching ' + stream.status)
      const reader = stream.body.getReader()
      let text = ''
      const until = Date.now() + 240000
      while (!text.includes('"kind":"turn_ended"') && Date.now() < until) {
        const chunk = await reader.read()
        if (chunk.done) break
        text += new TextDecoder().decode(chunk.value)
      }
      const entries = text.split('\\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
      const started = entries.find((entry) => entry.kind === 'turn_started')
      const ended = entries.find((entry) => entry.kind === 'turn_ended')
      const answer = entries.filter((entry) => entry.kind === 'event' && entry.event.type === 'text_delta').map((entry) => entry.event.content).join('')
      console.log('watched question: ' + (started ? started.message : 'none'))
      console.log('watched answer: ' + answer)
      console.log('watched end: ' + (ended ? String(ended.ok) : 'none'))
      process.exit(0)
    `])
    children.push(watcher.child)
    await waitFor(() => watcher.output().includes('watching 200'), 'the viewer to watch', 60_000, watcher.output)

    // The owner's own control turn, on the gateway's machine.
    const ownerTurn = nodeIn(NAMES.gateway, `
      import(${JSON.stringify(WS_MODULE)}).then(({ default: WebSocket }) => {
        const socket = new WebSocket('ws://127.0.0.1:8787/control', { headers: { authorization: 'Bearer ' + process.env.LOOPCLAW_CONTROL_TOKEN } })
        socket.on('open', () => socket.send(JSON.stringify({ type: 'chat', message: 'Reply with exactly the word KIWI.' })))
        socket.on('message', (data) => { const frame = JSON.parse(String(data)); if (frame.type === 'done' || frame.type === 'error') { console.log(frame.type === 'done' ? 'done' : JSON.stringify(frame)); socket.close(); process.exit(0) } })
      })`, 300_000)
    // `nodeIn` blocks the loop: let the gateway's output that arrived meanwhile be read first.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(ownerTurn.out.trim(), `${ownerTurn.err}\n${second.output().slice(-3000)}`).toBe('done')
    expect(await Promise.race([watcher.exited, new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 120_000))]), watcher.output()).toBe(0)

    const seen = watcher.output()
    expect(seen).toContain('http write: 403 read_only')
    expect(seen).toContain('socket chat: forbidden')
    expect(seen).toContain('watched question: Reply with exactly the word KIWI.')
    expect(/watched answer: .*KIWI/i.test(seen), seen).toBe(true)
    expect(seen).toContain('watched end: true')
    expect(second.output()).not.toContain('VIEWERWROTE')
    expect(docker(['exec', NAMES.gateway, ...cli(['id', 'members'])]).out).toMatch(/member\/viewer\s+"tablet"\s+connected \(relay\)/)
  })
})
