import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { requireLiveModel } from './support/chat-process.js'

/**
 * OC-20 against a real model, outside Telegram: in a Slack group the instance answers only a
 * message that mentions the bot, an owner's `/activation always` makes it answer every message of
 * that group while it runs, and `/activation mention` puts the gate back. Slack is a stand-in that
 * marks each group message the way the Slack adapter does. Runs only with LOOPCLAW_LIVE=1,
 * LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'support', 'group-instance.ts')
const roots: string[] = []
const children: ChildProcess[] = []
afterAll(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Every message the group received, in order, after the owner's `steps`. */
function group(steps: readonly string[]): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-group-'))
  roots.push(root)
  const paths = { state: join(root, 'state'), workspace: join(root, 'workspace'), home: join(root, 'home') }
  for (const path of Object.values(paths)) mkdirSync(path)
  const child = spawn(process.execPath, ['--import', TSX_LOADER, INSTANCE, paths.workspace, paths.state, ...steps], {
    env: {
      PATH: process.env.PATH,
      HOME: paths.home,
      XDG_CONFIG_HOME: join(root, 'config'),
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      LOOPCLAW_GROUP_ACTIVATION: 'mention',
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
      code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!) as string[]) : reject(new Error(`the instance exited ${String(code)}: ${err}`)),
    ),
  )
}

const say = (word: string): string => `Reply with the single word: ${word}`

describe.skipIf(!LIVE)('group activation outside Telegram against a real model (OC-20)', () => {
  it('a slack group is answered on a mention, on every message after /activation always, and on a mention again after /activation mention', { timeout: 400_000 }, async () => {
    requireLiveModel()
    // A message that gets no answer is followed by one that does: the group's turns run in order,
    // so an answer to the first would be there by the time the second one's arrives.
    const received = await group([
      `-.:${say('alpha')}`,
      `+!:${say('bravo')}`,
      '-!:/activation always',
      `-!:${say('charlie')}`,
      '-!:/activation mention',
      `-.:${say('delta')}`,
      `+!:${say('echo')}`,
    ])
    const words = received.map((text) => text.toLowerCase())
    expect(words).toHaveLength(5)
    expect(words[0]).toContain('bravo')
    expect(received[1]).toBe('Group activation is now always.')
    expect(words[2]).toContain('charlie')
    expect(received[3]).toBe('Group activation is now mention.')
    expect(words[4]).toContain('echo')
    expect(words.join(' ')).not.toMatch(/alpha|delta/)
  })
})
