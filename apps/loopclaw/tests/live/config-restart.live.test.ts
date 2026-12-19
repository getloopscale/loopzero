import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { runControlTurn } from './support/control-turn.js'
import { liveModelEnv, requireLiveModel } from './support/live-model.js'

/**
 * B-716, OC-94: a changed start-only setting (here the port and the control token) in the
 * configuration file of a running instance takes effect with no restart by the owner. The instance
 * answers a real-model turn on the first port, the file is rewritten, and a turn is answered on the
 * new port with the new token. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key, on Linux
 * (the successor is found through /proc to be ended).
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.platform === 'linux'
const TURN_MS = 120_000
const TSX_LOADER = import.meta.resolve('tsx')
const ENTRY = join(import.meta.dirname, '..', '..', 'src', 'main.ts')

let root: string | undefined
let child: ChildProcess | undefined

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

/** Every process started with this LOOPCLAW_CONFIG: the first instance and its successors. */
function instancesOf(config: string): number[] {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((name) => {
      try {
        return readFileSync(`/proc/${name}/environ`, 'utf8').split('\0').includes(`LOOPCLAW_CONFIG=${config}`)
      } catch {
        return false
      }
    })
    .map(Number)
}

afterAll(() => {
  if (root !== undefined) for (const pid of instancesOf(join(root, 'loopclaw.env'))) process.kill(pid, 'SIGKILL')
  child?.kill('SIGKILL')
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!LIVE)('a changed start-only setting restarts the instance', () => {
  it('answers a turn on the new port and token after the file changed', { timeout: TURN_MS * 3 }, async () => {
    const credentials = requireLiveModel()
    // A key goes into the configuration file; a subscription login's directory is handed to the process.
    const forwarded = liveModelEnv()
    root = mkdtempSync(join(tmpdir(), 'loopclaw-live-restart-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const config = join(root, 'loopclaw.env')
    const model = [`LOOPCLAW_MODEL="${process.env.LOOPCLAW_MODEL}"`, ...(credentials.kind === 'key' ? Object.entries(forwarded).map(([k, v]) => `${k}="${v}"`) : [])]
    const write = (port: number, token: string): void => writeFileSync(config, [...model, `LOOPCLAW_PORT="${port}"`, `LOOPCLAW_CONTROL_TOKEN="${token}"`, 'LOOPCLAW_OWNERS="telegram:owner"', ''].join('\n'))
    const [first, second] = [await freePort(), await freePort()]
    const [tokenA, tokenB] = [randomBytes(24).toString('base64url'), randomBytes(24).toString('base64url')]
    write(first, tokenA)
    child = spawn(process.execPath, ['--import', TSX_LOADER, ENTRY], {
      env: { PATH: process.env.PATH, HOME: root, LOOPCLAW_CONFIG: config, LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_STATE_DIR: join(root, 'state'), ...(credentials.kind === 'subscription' ? forwarded : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    child.stdout!.on('data', (chunk: Buffer) => (log += chunk.toString()))
    child.stderr!.on('data', (chunk: Buffer) => (log += chunk.toString()))

    const word = (): string => `w${randomInt(10 ** 8)}`
    const ask = async (port: number, token: string, watch = false): Promise<void> => {
      const expected = word()
      // The first instance may exit by design once it restarts, so only the first ask watches for it.
      const refused = (): void => {
        if (watch && child?.exitCode != null) throw new Error(`the instance exited before it listened:\n${log}`)
      }
      const send = (): ReturnType<typeof runControlTurn> => runControlTurn(port, token, `Reply with just this word: ${expected}`, TURN_MS)
      let turn: Awaited<ReturnType<typeof send>> | undefined
      for (let attempt = 0; attempt < 30 && turn === undefined; attempt++) {
        turn = await send().catch(() => undefined)
        if (turn === undefined) {
          refused()
          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
      }
      if (turn === undefined) throw new Error(`the instance never listened on ${port}:\n${log}`)
      for (let attempt = 0; attempt < 30 && turn.status !== 'finished' && !turn.text; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        refused()
        turn = await send().catch(() => turn!)
      }
      expect(turn.status, log).toBe('finished')
      expect(turn.text.toLowerCase(), log).toContain(expected)
    }
    await ask(first, tokenA, true)

    write(second, tokenB)
    await ask(second, tokenB)
    expect(log).toContain('restarting')
  })
})
