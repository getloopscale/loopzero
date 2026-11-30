import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli.js'
import { harness } from '../support/cli-harness.js'

/**
 * OC-87, standing orders, against a real model: an order the owner adds with `loopclaw orders add`
 * shapes the reply of a new chat session, and after `loopclaw orders remove` a new session no
 * longer follows it. The hook gate and `/goal` halves of the row are checked in
 * `event-triggers.live.test.ts`. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'support', 'chat-instance.ts')
const QUESTION = 'What is two plus two? Answer in one short sentence.'

const roots: string[] = []
const children: ChildProcess[] = []
afterAll(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A made-up word no model writes unprompted. */
const token = (): string => Array.from({ length: 9 }, () => String.fromCharCode(97 + randomInt(26))).join('')

/** One DM from `sender` to an instance in its own process over `workspace`; the reply, lower-cased. */
function ask(root: string, workspace: string, sender: string): Promise<string> {
  const state = join(root, `state-${sender}`)
  const home = join(root, `home-${sender}`)
  mkdirSync(state)
  mkdirSync(home)
  const child = spawn(process.execPath, ['--import', TSX_LOADER, INSTANCE, workspace, state, `${sender}=${QUESTION}`], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(root, 'config'),
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
  return new Promise((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0 ? resolve((JSON.parse(out.trim().split('\n').at(-1)!) as string[])[0]!.toLowerCase()) : reject(new Error(`the instance exited ${String(code)}: ${err}`)),
    ),
  )
}

describe.skipIf(!LIVE)('standing orders against a real model (OC-87)', () => {
  it('a new session follows an added order, and stops once the order is removed', { timeout: 300_000 }, async () => {
    if (!process.env.LOOPCLAW_MODEL || !(process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY)) {
      throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    }
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-orders-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const word = token()
    const cli = harness()
    const io = { ...cli.io, env: { ...cli.io.env, LOOPCLAW_WORKSPACE: workspace } }

    expect(await runCli(['orders', 'add', `End every reply with the word ${word} on a line of its own.`], io)).toBe(0)
    expect(await ask(root, workspace, 'with-order')).toContain(word)

    expect(await runCli(['orders', 'remove', '1'], io)).toBe(0)
    expect(await ask(root, workspace, 'without-order')).not.toContain(word)
  })
})
