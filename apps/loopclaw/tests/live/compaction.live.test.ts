import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

/**
 * OC-53 against a real model: `/compact` on a channel summarises the conversation, the reply names
 * a smaller token count than the one it started from, and the next turn still answers with a fact
 * given before the compaction. The instance runs in a process of its own. Runs only with
 * LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const TURN_TIMEOUT_MS = 300_000
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'support', 'chat-instance.ts')
const SENDER = 'live-compaction'

const roots: string[] = []
const children: ChildProcess[] = []

afterAll(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A random 8-letter word: the reply can hold it only if the summary kept it. */
const token = (): string => Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26))).join('')

function chat(texts: readonly string[]): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-compaction-'))
  roots.push(root)
  const paths = { state: join(root, 'state'), workspace: join(root, 'workspace'), home: join(root, 'home') }
  for (const path of Object.values(paths)) mkdirSync(path)
  const child = spawn(process.execPath, ['--import', TSX_LOADER, INSTANCE, paths.workspace, paths.state, ...texts.map((text) => `${SENDER}=${text}`)], {
    env: {
      PATH: process.env.PATH,
      HOME: paths.home,
      XDG_CONFIG_HOME: join(root, 'config'),
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      LOOPCLAW_TRANSCRIPTS: 'on',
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

describe.skipIf(!LIVE)('compaction against a real model (OC-53)', () => {
  it(
    '/compact shrinks the conversation and the next turn still knows a fact from before it',
    async () => {
      if (!process.env.LOOPCLAW_MODEL || !(process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY)) {
        throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
      }
      const word = token()
      const replies = await chat([
        `For this conversation my code word is ${word}. Reply with just: noted.`,
        'Write four paragraphs about how tides work.',
        'Now write four paragraphs about how volcanoes form.',
        '/compact',
        'What is my code word? Answer with the code word only.',
      ])
      const compacted = /Compacted \((\d+) → (\d+) tokens\)/.exec(replies[3] ?? '')
      expect(compacted, `the /compact reply was: ${String(replies[3])}`).not.toBeNull()
      expect(Number(compacted?.[2])).toBeLessThan(Number(compacted?.[1]))
      expect(replies[4]?.toLowerCase()).toContain(word)
    },
    TURN_TIMEOUT_MS,
  )
})
