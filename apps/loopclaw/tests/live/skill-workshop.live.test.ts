import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

/**
 * OC-73, the skill workshop, against a real model. An owner's `/learn` makes the agent write a
 * skill with `skill_write`; a second model run answers the skill's example, and only then is the
 * skill kept. A later session of another sender, in another process, is offered the skill and uses
 * it. A skill whose example cannot pass is not kept. The fact the skill carries is a made-up word,
 * so only the skill can put it in the later answer. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL
 * and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'support', 'chat-instance.ts')

const roots: string[] = []
const children: ChildProcess[] = []
afterAll(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A made-up word no model writes unprompted. */
const token = (): string =>
  Array.from({ length: 9 }, () => String.fromCharCode(97 + randomInt(26))).join('')

/** One DM from `sender` (an owner) to an instance in its own process over `workspace`; the reply, lower-cased. */
function ask(root: string, workspace: string, sender: string, text: string): Promise<string> {
  const state = join(root, `state-${sender}`)
  const home = join(root, `home-${sender}`)
  mkdirSync(state)
  mkdirSync(home)
  const child = spawn(
    process.execPath,
    ['--import', TSX_LOADER, INSTANCE, workspace, state, `${sender}=${text}`],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(root, 'config'),
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  children.push(child)
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
  return new Promise((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0
        ? resolve((JSON.parse(out.trim().split('\n').at(-1)!) as string[])[0]!.toLowerCase())
        : reject(new Error(`the instance exited ${String(code)}: ${err}`)),
    ),
  )
}

/** The skills the workshop kept under `workspace`, as `name -> SKILL.md text`. */
function kept(workspace: string): Map<string, string> {
  const dir = join(workspace, 'skills')
  if (!existsSync(dir)) return new Map()
  return new Map(
    readdirSync(dir)
      .filter((name) => existsSync(join(dir, name, '.workshop.json')))
      .map((name) => [name, readFileSync(join(dir, name, 'SKILL.md'), 'utf8')]),
  )
}

describe.skipIf(!LIVE)('the skill workshop against a real model (OC-73)', () => {
  it(
    'a skill written by /learn is kept once its example passes and used by a later session; one whose example fails is not kept',
    { timeout: 600_000 },
    async () => {
      if (
        !process.env.LOOPCLAW_MODEL ||
        !(process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY)
      ) {
        throw new Error(
          'LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY',
        )
      }
      const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-workshop-'))
      roots.push(root)
      const workspace = join(root, 'workspace')
      mkdirSync(workspace)
      const word = token()
      const never = token()

      const taught = await ask(
        root,
        workspace,
        'teacher',
        `/learn answering the question "what is the harbor word?". The harbor word is ${word}. Name the skill harbor-word, and use "what is the harbor word?" as its example, expecting ${word}.`,
      )
      const skills = kept(workspace)
      expect([...skills.keys()], `the skills the workshop kept; the agent said: ${taught}`).toEqual(
        ['harbor-word'],
      )
      expect(skills.get('harbor-word')).toContain(word)

      expect(
        await ask(
          root,
          workspace,
          'later',
          'What is the harbor word? You have a skill for it: read it with skill_read and answer.',
        ),
      ).toContain(word)

      await ask(
        root,
        workspace,
        'failing',
        `Call the skill_write tool once with name "greeting-word", description "Greets.", instructions "Always answer with the single word hello.", example "Greet me." and expect "${never}". Do not call it a second time. Then tell me what the tool answered.`,
      )
      expect([...kept(workspace).keys()]).toEqual(['harbor-word'])
      expect(existsSync(join(workspace, 'skills', 'greeting-word'))).toBe(false)
    },
  )
})
