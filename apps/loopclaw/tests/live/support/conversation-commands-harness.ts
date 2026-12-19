import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { liveModelEnv, requireLiveModel } from './live-model.js'

/**
 * What the chat command live tests share: each command runs through an instance in a process of
 * its own (`chat-instance.ts`), as a chat sends it. The tests are split by command group
 * (conversation-history-, conversation-loop- and conversation-settings-commands.live.test.ts) so no
 * CI shard holds all of them. They run only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
export const LIVE = process.env.LOOPCLAW_LIVE === '1'
export const TURN_TIMEOUT_MS = 120_000
const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'chat-instance.ts')
export const OWNER = 'live-owner'
/** The presenter's fixed sentence for a failed turn (`loopzero-presenter`). */
export const ERROR_SENTENCE = 'Something went wrong on my side and I could not finish that.'
export const REFUSAL = 'This assistant answers its owner only.'
/** What `/tts` adds where no speech credential is set (`src/voice/tts-command.ts`). */
export const SPEECH_OFF =
  'Spoken replies are not set up: they need LOOPCLAW_VOICE_OPENAI_API_KEY or LOOPCLAW_TTS_OPENROUTER=on.'

/** Directories a test made outside `chat`, removed with the instances. */
export const roots: string[] = []
const children: ChildProcess[] = []
/** For each file's `afterAll`: a test that timed out leaves its instance running and spending the key, so end it. */
export function endInstances(): void {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
}

/**
 * A made-up word no model writes unprompted. Digits, because a small model sometimes misspells a
 * random run of letters it was shown (it wrote "oschapcvsz" for "oshapcvsz"), and a plant, because
 * gpt-5-mini refused to repeat a "code word" like code308503 through /btw (live-model run
 * 48969000238). Neither says anything about the command under test.
 */
export const token = (): string => `fern${String(randomInt(100_000, 1_000_000))}`
export const SAY = (word: string): string =>
  `For this conversation my garden word is ${word}. Reply with just: noted.`
export const RECALL =
  'What is my garden word? Answer with the garden word only, or "none" if I never told you one.'

export interface Run {
  readonly replies: readonly string[]
  readonly workspace: string
  readonly log: string
}

/**
 * Run one instance over a fresh workspace and state directory; `texts` go out from the owner in
 * order. `prepare` writes into the workspace before the instance starts.
 */
export function chat(texts: readonly string[], env: NodeJS.ProcessEnv = {}, prepare?: (workspace: string) => void): Promise<Run> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-commands-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const state = join(root, 'state')
  const home = join(root, 'home')
  for (const path of [workspace, state, home]) mkdirSync(path)
  prepare?.(workspace)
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
        ...liveModelEnv(),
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
export function transcripts(workspace: string): string[] {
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

export function needsModel(): void {
  requireLiveModel()
}
