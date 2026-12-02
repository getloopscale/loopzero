import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

/**
 * `/fork`, `/btw`, `/export`, `/tts`, `/loop`, `/allowlist` and `/fast` against a real model, each through
 * an instance in a process of its own (`support/chat-instance.ts`), as a chat sends them. Runs only
 * with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const TURN_TIMEOUT_MS = 120_000
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'support', 'chat-instance.ts')
const OWNER = 'live-owner'
/** The presenter's fixed sentence for a failed turn (`loopzero-presenter`). */
const ERROR_SENTENCE = 'Something went wrong on my side and I could not finish that.'
const REFUSAL = 'This assistant answers its owner only.'
/** What `/tts` adds where no speech credential is set (`src/voice/tts-command.ts`). */
const SPEECH_OFF =
  'Spoken replies are not set up: they need LOOPCLAW_VOICE_OPENAI_API_KEY and a Telegram bot (LOOPCLAW_TELEGRAM_TOKEN).'

const roots: string[] = []
const children: ChildProcess[] = []
afterAll(() => {
  // A test that timed out leaves its instance running and spending the key: end it.
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * A made-up code no model writes unprompted. Digits, because a small model sometimes misspells a
 * random run of letters it was shown (it wrote "oschapcvsz" for "oshapcvsz"), and that says nothing
 * about the command under test.
 */
const token = (): string => `code${String(randomInt(100_000, 1_000_000))}`
const SAY = (word: string): string =>
  `For this conversation my code word is ${word}. Reply with just: noted.`
const RECALL =
  'What is my code word? Answer with the code word only, or "none" if I never told you one.'

interface Run {
  readonly replies: readonly string[]
  readonly workspace: string
  readonly log: string
}

/** Run one instance over a fresh workspace and state directory; `texts` go out from the owner in order. */
function chat(texts: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<Run> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-commands-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const state = join(root, 'state')
  const home = join(root, 'home')
  for (const path of [workspace, state, home]) mkdirSync(path)
  const child = spawn(
    process.execPath,
    [
      '--import',
      TSX_LOADER,
      INSTANCE,
      workspace,
      state,
      ...texts.map((text) => `${OWNER}=${text}`),
    ],
    {
      env: {
        PATH: process.env.PATH,
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        HOME: home,
        XDG_CONFIG_HOME: join(root, 'config'),
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        // One owner, one conversation: memory would carry a word into a session that never heard it.
        LOOPCLAW_MEMORY: 'off',
        ...env,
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
        ? resolve({
            replies: JSON.parse(out.trim().split('\n').at(-1)!) as string[],
            workspace,
            log: err,
          })
        : reject(new Error(`the instance exited ${String(code)}: ${err}`)),
    ),
  )
}

/** The text of every transcript the instance wrote under its workspace, one entry per file. */
function transcripts(workspace: string): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.jsonl')) found.push(readFileSync(path, 'utf8'))
    }
  }
  walk(join(workspace, '.loopclaw'))
  return found
}

function needsModel(): void {
  if (
    !process.env.LOOPCLAW_MODEL ||
    !(process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY)
  ) {
    throw new Error(
      'LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY',
    )
  }
}

describe.skipIf(!LIVE)('chat commands against a real model', () => {
  it(
    '/fork continues with the history in a new session and leaves the original transcript without the later turn',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), '/fork', RECALL], { LOOPCLAW_TRANSCRIPTS: 'on' })

      expect(run.replies[1], run.log).toBe(
        'Forked this conversation with its 2 messages. From here on you are talking in the fork; the original was not changed.',
      )
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      const files = transcripts(run.workspace)
      expect(files, run.log).toHaveLength(2)
      const original = files.find((text) => !text.includes('What is my code word?'))
      const fork = files.find((text) => text.includes('What is my code word?'))
      expect(original, run.log).toContain(word)
      expect(fork, run.log).toContain(word)
    },
  )

  it(
    '/btw answers from the conversation and the question stays out of the transcript',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), `/btw ${RECALL}`], { LOOPCLAW_TRANSCRIPTS: 'on' })

      expect(run.replies[1]!.toLowerCase(), run.log).toContain(word)
      const files = transcripts(run.workspace)
      expect(files, run.log).toHaveLength(1)
      expect(files[0], run.log).toContain(word)
      expect(files[0], run.log).not.toContain('What is my code word?')
    },
  )

  it(
    '/export writes the conversation the model took part in as an HTML file in the workspace, between real turns',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), '/export', RECALL, '/export exports/again.html'])

      const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.$/.exec(run.replies[1]!)?.[1]
      expect(path, run.replies[1]).toBeDefined()
      const html = readFileSync(join(run.workspace, path!), 'utf8')
      expect(html.startsWith('<!doctype html>'), run.log).toBe(true)
      expect(html, run.log).toContain(word)
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[3], run.log).toBe('Exported this conversation (4 messages) to exports/again.html in the workspace.')
      expect(readFileSync(join(run.workspace, 'exports', 'again.html'), 'utf8'), run.log).toContain('What is my code word?')
    },
  )

  it(
    '/tts sets spoken replies for this chat and for every chat between real turns, kept in the state directory',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([
        SAY(word),
        '/tts chat on',
        '/tts',
        '/tts off',
        RECALL,
        '/allowlist add telegram:live-guest',
        '@as:live-guest:/tts on',
      ])

      // No speech credential is set here, so every command says so and the answers stay text.
      expect(run.replies[1], run.log).toBe(`In this chat every answer is spoken.\n${SPEECH_OFF}`)
      expect(run.replies[2], run.log).toContain('Spoken replies here: every answer is spoken (set for this chat).')
      expect(run.replies[3], run.log).toBe(`Spoken replies for every chat without its own setting: every answer is text.\n${SPEECH_OFF}`)
      expect(run.replies[4]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[5], run.log).toBe('Allowed telegram:live-guest.')
      expect(run.replies[6], run.log).toBe('Only an owner can ask for that, in a direct message.')
      expect(JSON.parse(readFileSync(join(run.workspace, '..', 'state', 'tts.json'), 'utf8')), run.log).toEqual({
        version: 1,
        mode: 'off',
        chats: { 'telegram:telegram-channel-live-owner': 'on' },
      })
    },
  )

  it(
    '/loop runs its prompt on the scheduler and answers in the chat, then shows it with status and stops it with a bare stop',
    { timeout: 300_000 },
    async () => {
      needsModel()
      const word = token()
      const prompt = `Reply with exactly this word and nothing else: ${word}`

      // The scheduled run builds its agent with the workers' factory, as `main.ts` passes it.
      const run = await chat(
        [`/loop 1m ${prompt}`, `@await:${word}`, '/loop status', '/loop stop', '/loop list'],
        { LOOPCLAW_LIVE_WORKERS: 'on' },
      )

      expect(run.replies[0], run.log).toMatch(
        /^Started loop loop-[0-9a-f]{6}: every 1m I will answer /,
      )
      expect(run.replies[1]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[2], run.log).toContain('Loops in this chat (1):')
      expect(run.replies[3], run.log).toBe('Stopped 1 loop.')
      expect(run.replies[4], run.log).toBe('No loop runs in this chat.')
    },
  )

  it(
    '/allowlist add lets a guest talk to the model, and remove refuses them again',
    { timeout: TURN_TIMEOUT_MS * 5 },
    async () => {
      needsModel()
      const guest = 'live-guest'
      const hello = '@as:live-guest:Say hello in one short sentence.'

      const run = await chat([
        hello,
        `/allowlist add telegram:${guest}`,
        hello,
        `/allowlist remove telegram:${guest}`,
        hello,
      ])

      expect(run.replies[0], run.log).toBe(REFUSAL)
      expect(run.replies[1], run.log).toBe(`Allowed telegram:${guest}.`)
      expect(run.replies[2], run.log).not.toBe(REFUSAL)
      expect(run.replies[2], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[2]!.trim(), run.log).not.toBe('')
      expect(run.replies[3], run.log).toBe(`Removed telegram:${guest}.`)
      expect(run.replies[4], run.log).toBe(REFUSAL)
    },
  )

  it(
    '/fast sends the turns to the fast model while on and back to the primary once off',
    { timeout: TURN_TIMEOUT_MS * 6 },
    async () => {
      needsModel()
      const provider = process.env.LOOPCLAW_MODEL!.split('/')[0]!
      // A fast model the provider does not have: a turn can only fail if it really went to that model.
      const missing = `${provider}/loopclaw-no-such-model-${token()}`
      const question = 'What is two plus two? Answer with the number only.'

      const run = await chat([question, '/fast', question, '/fast off', question], {
        LOOPCLAW_FAST_MODEL: missing,
      })

      expect(run.replies[0], run.log).toContain('4')
      expect(run.replies[1], run.log).toBe(`This chat now runs on the fast model, ${missing}.`)
      expect(run.replies[2], run.log).toBe(ERROR_SENTENCE)
      expect(run.replies[3], run.log).toBe(`This chat is back on ${process.env.LOOPCLAW_MODEL!}.`)
      expect(run.replies[4], run.log).toContain('4')
    },
  )

  it(
    '/fast answers on a real fast model of the same provider',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const provider = process.env.LOOPCLAW_MODEL!.split('/')[0]!
      const fast = process.env.LOOPCLAW_LIVE_FAST_MODEL ?? `${provider}/openai/gpt-4o-mini`

      const run = await chat(['/fast on', 'What is two plus two? Answer with the number only.'], {
        LOOPCLAW_FAST_MODEL: fast,
      })

      expect(run.replies[0], run.log).toBe(`This chat now runs on the fast model, ${fast}.`)
      expect(run.replies[1], run.log).toContain('4')
    },
  )
})
