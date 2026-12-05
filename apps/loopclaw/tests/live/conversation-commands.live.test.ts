import { type ChildProcess, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

/**
 * `/fork`, `/btw`, `/export`, `/export-trajectory`, `/tts`, `/loop`, `/allowlist` and `/fast` against a real model, each through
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
  'Spoken replies are not set up: they need LOOPCLAW_VOICE_OPENAI_API_KEY or LOOPCLAW_TTS_OPENROUTER=on, and a Telegram bot (LOOPCLAW_TELEGRAM_TOKEN).'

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

/**
 * Run one instance over a fresh workspace and state directory; `texts` go out from the owner in
 * order. `prepare` writes into the workspace before the instance starts.
 */
function chat(texts: readonly string[], env: NodeJS.ProcessEnv = {}, prepare?: (workspace: string) => void): Promise<Run> {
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

      const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.\nSystem prompt: \d+ chars\. Tools: [1-9]\d*\.$/.exec(run.replies[1]!)?.[1]
      expect(path, run.replies[1]).toBeDefined()
      const html = readFileSync(join(run.workspace, path!), 'utf8')
      expect(html.startsWith('<!doctype html>'), run.log).toBe(true)
      expect(html, run.log).toContain(word)
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[3], run.log).toMatch(/^Exported this conversation \(4 messages\) to exports\/again\.html in the workspace\.\nSystem prompt: /)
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
      expect(run.replies[5], run.log).toBe('Allowed telegram:live-guest in direct messages.')
      expect(run.replies[6], run.log).toBe('Only an owner can ask for that, in a direct message.')
      expect(JSON.parse(readFileSync(join(run.workspace, '..', 'state', 'tts.json'), 'utf8')), run.log).toEqual({
        version: 2,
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
    '/loop without an interval runs self-paced, waiting the delay the model picked before its second run, until /loop stop',
    { timeout: 420_000 },
    async () => {
      needsModel()
      const word = token()
      const times = join(mkdtempSync(join(tmpdir(), 'loopclaw-live-times-')), 'sent.json')
      roots.push(join(times, '..'))
      const prompt = `Reply with exactly this word: ${word}. Then pick 20 seconds as the delay before the next check.`

      // A minute of minimum delay would make two runs take minutes; 5s lets the model's 20s stand.
      const run = await chat(
        [`/loop ${prompt}`, `@await:${word}`, `@await:${word}`, '/loop status', '/loop stop'],
        { LOOPCLAW_LIVE_WORKERS: 'on', LOOPCLAW_LOOP_PACING_MIN: '5s', LOOPCLAW_LIVE_SENT_TIMES_FILE: times },
      )

      expect(run.replies[0], run.log).toMatch(
        /^Started loop loop-[0-9a-f]{6}: I will answer ".*" here, first in 5s, then after a delay I pick each time between 5s and 1h \(15m when I pick none\)\./s,
      )
      expect(run.replies[1]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      // The token that picked the delay never reaches the chat.
      expect(run.replies[1], run.log).not.toMatch(/\[NEXT/i)
      expect(run.log).toMatch(/scheduler: job loop self-paced: next run in 20s \(chosen by the run\)/)
      const answers = (JSON.parse(readFileSync(times, 'utf8')) as { text: string; at: number }[]).filter(
        (sent) => sent.text.toLowerCase().includes(word) && !sent.text.startsWith('Started loop'),
      )
      expect(answers.length, run.log).toBeGreaterThanOrEqual(2)
      const gap = answers[1]!.at - answers[0]!.at
      // The second answer comes after the chosen 20s plus its own turn, never on the 15m default.
      expect(gap, run.log).toBeGreaterThanOrEqual(20_000)
      expect(gap, run.log).toBeLessThan(110_000)
      expect(run.replies[3], run.log).toMatch(/^Loops in this chat \(1\):\n- loop-[0-9a-f]{6}: self-paced between 5s and 1h, next run in \d+s:/)
      expect(run.replies[4], run.log).toBe('Stopped 1 loop.')
    },
  )

  it(
    '/loop 30s runs its prompt every thirty seconds until /loop stop',
    { timeout: 420_000 },
    async () => {
      needsModel()
      const word = token()
      const times = join(mkdtempSync(join(tmpdir(), 'loopclaw-live-times-')), 'sent.json')
      roots.push(join(times, '..'))
      const prompt = `Reply with exactly this word and nothing else: ${word}`

      const run = await chat(
        [`/loop 30s ${prompt}`, `@await:${word}`, `@await:${word}`, '/loop status', '/loop stop'],
        { LOOPCLAW_LIVE_WORKERS: 'on', LOOPCLAW_LIVE_SENT_TIMES_FILE: times },
      )

      expect(run.replies[0], run.log).toMatch(/^Started loop loop-[0-9a-f]{6}: every 30s I will answer /)
      expect(run.replies[1]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      const answers = (JSON.parse(readFileSync(times, 'utf8')) as { text: string; at: number }[]).filter(
        (sent) => sent.text.toLowerCase().includes(word) && !sent.text.startsWith('Started loop'),
      )
      expect(answers.length, run.log).toBeGreaterThanOrEqual(2)
      // Both runs start on the 30s grid; only their turn times differ.
      const gap = answers[1]!.at - answers[0]!.at
      expect(gap, run.log).toBeGreaterThan(15_000)
      expect(gap, run.log).toBeLessThan(45_000)
      expect(run.replies[3], run.log).toMatch(/^Loops in this chat \(1\):\n- loop-[0-9a-f]{6}: every 30s: /)
      expect(run.replies[4], run.log).toBe('Stopped 1 loop.')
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
      expect(run.replies[1], run.log).toBe(`Allowed telegram:${guest} in direct messages.`)
      expect(run.replies[2], run.log).not.toBe(REFUSAL)
      expect(run.replies[2], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[2]!.trim(), run.log).not.toBe('')
      expect(run.replies[3], run.log).toBe(`Removed telegram:${guest} from direct messages.`)
      expect(run.replies[4], run.log).toBe(REFUSAL)
    },
  )

  it(
    '/allowlist add without a platform allows the sender on the current channel in direct messages only, and a group entry lets them talk in a group',
    { timeout: TURN_TIMEOUT_MS * 5 },
    async () => {
      needsModel()
      const guest = 'live-guest'
      const hello = 'Say hello in one short sentence.'

      const run = await chat(
        [
          `/allowlist add ${guest}`,
          `@as:${guest}:${hello}`,
          `@group-quiet:${guest}:${hello}`,
          `/allowlist add group ${guest}`,
          `@group:${guest}:${hello}`,
          '/allowlist all',
        ],
        { LOOPCLAW_GROUP_ACTIVATION: 'always' },
      )

      expect(run.replies[0], run.log).toBe(`Allowed telegram:${guest} in direct messages.`)
      expect(run.replies[1], run.log).not.toBe(REFUSAL)
      expect(run.replies[1], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[1]!.trim(), run.log).not.toBe('')
      // A direct-message entry does not reach a group: the policy drops the message without a word.
      expect(run.replies[2], run.log).toBe('(no reply)')
      expect(run.replies[3], run.log).toBe(`Allowed telegram:${guest} in groups.`)
      expect(run.replies[4], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[4]!.trim(), run.log).not.toBe('')
      expect(run.replies[5], run.log).toBe(
        `Allowlist for telegram\nDM policy: allowlist\nGroup activation: always\nDirect messages: telegram:${guest}\nGroups: telegram:${guest}`,
      )
      expect(JSON.parse(readFileSync(join(run.workspace, '..', 'state', 'allowlist.json'), 'utf8')), run.log).toEqual({
        version: 3,
        dm: [],
        group: [],
        accounts: { default: { dm: [`telegram:${guest}`], group: [`telegram:${guest}`] } },
      })
    },
  )

  it(
    '/export-trajectory writes a folder with a manifest and events timed by the transcript after real turns with a tool call',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const word = token()
      const skill = ['---', 'name: harbor-word', 'description: Gives the harbor word. Read it with skill_read when asked for the harbor word.', '---', `The harbor word is ${word}. Reply with it exactly.`, ''].join('\n')
      const started = Date.now()

      const run = await chat(
        ['What is the harbor word? Read the harbor-word skill with the skill_read tool, then reply with the word only.', '/export-trajectory'],
        {},
        (workspace) => {
          mkdirSync(join(workspace, 'skills', 'harbor-word'), { recursive: true })
          writeFileSync(join(workspace, 'skills', 'harbor-word', 'SKILL.md'), skill)
        },
      )
      const ended = Date.now()

      expect(run.replies[0]!.toLowerCase(), run.log).toContain(word)
      const folder = /^Exported the trajectory of this conversation \(\d+ events from \d+ messages\) to the folder (trajectory-exports\/loopclaw-trajectory-[\w-]+) in the workspace\.\n/.exec(run.replies[1]!)?.[1]
      expect(folder, run.replies[1]).toBeDefined()
      const at = join(run.workspace, folder!)
      const manifest = JSON.parse(readFileSync(join(at, 'manifest.json'), 'utf8')) as { traceSchema: string; eventCount: number; contents: { path: string }[]; warnings?: unknown }
      expect(manifest.traceSchema).toBe('loopzero-trajectory')
      expect(manifest.warnings, JSON.stringify(manifest)).toBeUndefined()
      expect(manifest.contents.map((entry) => entry.path)).toEqual(expect.arrayContaining(['events.jsonl', 'session-branch.json', 'metadata.json', 'tools.json']))
      const lines = readFileSync(join(at, 'events.jsonl'), 'utf8').trim().split('\n')
      const events = lines.map(
        (line) =>
          JSON.parse(line) as {
            traceSchema: string
            seq: number
            type: string
            ts?: string
            source: string
            data: { systemPrompt?: string; tools?: { name: string }[]; name?: string; toolCallId?: string; message?: { toolCallId?: string; content?: { text?: string }[] } }
          },
      )
      expect(manifest.eventCount).toBe(events.length)
      expect(events.every((event) => event.traceSchema === 'loopzero-trajectory'), run.log).toBe(true)
      expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1))
      expect(events[0]!.type).toBe('context.compiled')
      expect(events[0]!.data.tools!.map((tool) => tool.name)).toContain('skill_read')
      // Every transcript event carries the time its record was written, inside the run.
      for (const event of events.filter((entry) => entry.source === 'transcript')) {
        const time = Date.parse(event.ts ?? '')
        expect(time, JSON.stringify(event)).toBeGreaterThanOrEqual(started)
        expect(time, JSON.stringify(event)).toBeLessThanOrEqual(ended)
      }
      const call = events.find((event) => event.type === 'tool.call' && event.data.name === 'skill_read')
      expect(call, lines.join('\n')).toBeDefined()
      const result = events.find((event) => event.type === 'tool.result' && event.data.message?.toolCallId === call!.data.toolCallId)
      expect(JSON.stringify(result?.data.message?.content), lines.join('\n')).toContain(word)
      expect(events.at(-1)!.type).toBe('assistant.message')
      // The key the turns ran on never reaches the bundle.
      const key = process.env.OPENROUTER_API_KEY ?? process.env.LOOPZERO_API_KEY ?? ''
      for (const name of readdirSync(at)) expect(readFileSync(join(at, name), 'utf8').includes(key), name).toBe(false)
    },
  )

  it(
    '/tts with a persona and a limit speaks a summary made by the real model as real OpenRouter audio',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      if (!process.env.OPENROUTER_API_KEY) throw new Error('this check speaks over OpenRouter: it needs OPENROUTER_API_KEY')
      const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-tts-'))
      roots.push(root)
      const carried = join(root, 'carried.json')
      const long = 'The harbor opens at dawn, the boats leave at six, the market fills by seven, and the tide turns at noon. '.repeat(6).trim()

      const run = await chat(
        ['/tts provider', '/tts persona narrator', '/tts limit 120', `/tts audio ${long}`, '/tts status'],
        {
          LOOPCLAW_TTS_OPENROUTER: 'on',
          LOOPCLAW_TTS_PERSONAS: JSON.stringify({ narrator: { label: 'Narrator', provider: 'openrouter', providers: { openrouter: { voice: 'af_heart' } } } }),
          LOOPCLAW_LIVE_ATTACHMENTS_FILE: carried,
        },
      )

      expect(run.replies[0], run.log).toContain('- openrouter: set up')
      expect(run.replies[1], run.log).toBe('Speech persona: narrator.')
      expect(run.replies[2], run.log).toBe('Spoken text limit: 120 characters.')
      expect(run.replies[3], run.log).toBe('AI-generated voice')
      expect(run.replies[4], run.log).toMatch(/Last spoken reply: sent at \S+ by openrouter, summarized\.$/)
      const audio = (JSON.parse(readFileSync(carried, 'utf8')) as { kind: string; mediaType: string; bytes: number }[][]).flat()
      expect(audio, run.log).toEqual([expect.objectContaining({ kind: 'audio', mediaType: 'audio/mpeg' })])
      expect(audio[0]!.bytes, run.log).toBeGreaterThan(1000)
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
      expect(run.replies[1], run.log).toBe(fastOnText(missing))
      expect(run.replies[2], run.log).toBe(ERROR_SENTENCE)
      expect(run.replies[3], run.log).toBe(fastOffText(process.env.LOOPCLAW_MODEL!))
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

      expect(run.replies[0], run.log).toBe(fastOnText(fast))
      expect(run.replies[1], run.log).toContain('4')
    },
  )

  it(
    "/fast with no fast model asks the provider's priority tier on the chat's own model, and the turn answers",
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      if (!hasPriorityTier()) throw new Error(`${process.env.LOOPCLAW_MODEL!} has no priority tier; run this on openrouter, openai, google, gemini or anthropic`)
      const question = 'What is two plus two? Answer with the number only.'

      const run = await chat(['/fast on', question, '/fast status', '/fast off', question])

      expect(run.replies[0], run.log).toBe('Fast mode is on for this chat: its requests ask the provider for the priority tier.')
      expect(run.replies[1], run.log).toContain('4')
      expect(run.replies[2], run.log).toBe('Fast mode is on for this chat.')
      expect(run.replies[3], run.log).toBe('Fast mode is off for this chat.')
      expect(run.replies[4], run.log).toContain('4')
    },
  )
})

/** Whether the provider of LOOPCLAW_MODEL has the priority tier `/fast` asks for (`src/agent/fast-model.ts`). */
function hasPriorityTier(): boolean {
  return ['openai', 'openrouter', 'gemini', 'google', 'anthropic'].includes(process.env.LOOPCLAW_MODEL!.split('/')[0]!)
}

/** What `/fast on` answers with a fast model set: the tier rides along where the provider has one. */
function fastOnText(fast: string): string {
  return hasPriorityTier()
    ? `Fast mode is on for this chat: it runs on ${fast} and asks the provider for the priority tier.`
    : `This chat now runs on the fast model, ${fast}.`
}

function fastOffText(primary: string): string {
  return hasPriorityTier() ? `Fast mode is off for this chat: it is back on ${primary}.` : `This chat is back on ${primary}.`
}
