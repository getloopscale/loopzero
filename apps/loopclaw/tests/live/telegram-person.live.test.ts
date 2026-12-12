import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * OC-2, OC-49, OC-102 and OC-103 on the real Telegram, with a person on the other side. The LoopClaw entry
 * runs as a process of its own on the bot token, with a recorder preloaded that writes each Bot API
 * call it makes (`support/telegram-api-recorder.ts`). Each case prints what the person must send to
 * the bot, waits for that message to arrive, and then checks what the bot did in that chat.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_TELEGRAM_PERSON=1, LOOPCLAW_TELEGRAM_TOKEN, OPENROUTER_API_KEY
 * and LOOPCLAW_LIVE_TELEGRAM_OWNER, the Telegram user id of the person, who is made the owner. Nothing
 * else may poll the same bot while it runs. The cases run in order and share the instance.
 * `LOOPCLAW_LIVE_TELEGRAM_LOG` names a file that gets the instance's whole output, for a failure.
 * With `LOOPCLAW_VOICE_DEEPGRAM_API_KEY` set, a last case asks the person to send an audio file the
 * test synthesizes, and checks that Deepgram's transcript reached the model.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_TELEGRAM_PERSON === '1'
const TOKEN = (process.env.LOOPCLAW_TELEGRAM_TOKEN ?? '').trim()
const OWNER = (process.env.LOOPCLAW_LIVE_TELEGRAM_OWNER ?? '').trim()
const OPENROUTER = (process.env.OPENROUTER_API_KEY ?? '').trim()
const DEEPGRAM = (process.env.LOOPCLAW_VOICE_DEEPGRAM_API_KEY ?? '').trim()
/** Spoken code words: each is one plain English word a transcriber writes the same way every time. */
const CODE_WORDS = ['lantern', 'volcano', 'pineapple', 'harbor', 'meadow', 'compass', 'glacier', 'orchard']
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/mistralai/mistral-small-3.2-24b-instruct').trim()
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_TELEGRAM_LOG
/** How long a case waits for the person to send the message it asked for. */
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 120_000

interface Call {
  readonly at: number
  readonly method: string
  readonly ok?: boolean
  readonly from_id?: number
  readonly chat_id?: number | string
  readonly message_id?: number
  readonly result_message_id?: number
  readonly result_chat_id?: number
  readonly text?: string
  readonly voice?: boolean
  readonly audio?: boolean
  readonly fields?: readonly string[]
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

describe.skipIf(!LIVE || TOKEN === '' || OWNER === '' || OPENROUTER === '')('LoopClaw on the real Telegram, with a person in the chat', () => {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-telegram-person-'))
  const record = join(root, 'bot-api.jsonl')
  let child: ChildProcess | undefined
  let output = ''

  const calls = (): Call[] =>
    existsSync(record)
      ? readFileSync(record, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as Call)
      : []

  async function until<T>(find: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = find()
      if (found !== undefined) return found
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${output.slice(-2000)}`)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  /** Asks the person to send `text` and waits for it to reach the bot from the owner. */
  async function personSends(text: string): Promise<Call> {
    process.stderr.write(`\n>>> send the bot this message: ${text}\n`)
    return until(
      () => calls().find((call) => call.method === 'inbound' && String(call.from_id) === OWNER && call.text?.includes(text) === true),
      PERSON_TIMEOUT_MS,
      `the person's message "${text}"`,
    )
  }

  beforeAll(async () => {
    const port = 20000 + Math.floor(Math.random() * 20000)
    child = spawn(
      process.execPath,
      [
        '--import', join(APP, 'node_modules/tsx/dist/loader.mjs'),
        '--import', join(APP, 'tests/live/support/telegram-api-recorder.ts'),
        join(APP, 'src/main.ts'),
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: join(root, 'home'),
          XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
          LOOPCLAW_MODEL: MODEL,
          OPENROUTER_API_KEY: OPENROUTER,
          LOOPCLAW_PORT: String(port),
          LOOPCLAW_OWNERS: `telegram:${OWNER}`,
          LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
          LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
          LOOPCLAW_TELEGRAM_TOKEN: TOKEN,
          LOOPCLAW_TTS_OPENROUTER: 'on',
          ...(DEEPGRAM === '' ? {} : { LOOPCLAW_VOICE_DEEPGRAM_API_KEY: DEEPGRAM }),
          LOOPCLAW_LIVE_TELEGRAM_RECORD: record,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const keep = (chunk: Buffer): void => {
      output += chunk.toString()
      if (LOG !== undefined) appendFileSync(LOG, chunk)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    await until(() => (output.includes('control plane listening') ? true : undefined), 60_000, 'the instance to start')
    await until(() => (calls().some((call) => call.method === 'getUpdates' || call.method === 'inbound') || output.includes('telegram') ? true : undefined), 30_000, 'Telegram polling')
  }, 120_000)

  afterAll(async () => {
    child?.kill('SIGTERM')
    await new Promise((resolve) => setTimeout(resolve, 2000))
    child?.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })

  it('answers a person who messages the bot', { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS }, async () => {
    const word = nonce()
    const inbound = await personSends(`Repeat this code back to me: ${word}`)

    const reply = await until(
      () =>
        calls().find(
          (call) => call.at > inbound.at && (call.method === 'sendMessage' || call.method === 'editMessageText') &&
            String(call.chat_id) === String(inbound.chat_id) && call.ok === true && call.text?.includes(word) === true,
        ),
      REPLY_TIMEOUT_MS,
      'the reply',
    )
    expect(reply.text).toContain(word)
  })

  it('edits its reply in place while the answer streams', { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS }, async () => {
    const word = nonce()
    const inbound = await personSends(`Write about 300 words on how ocean tides work, in plain prose, and end with the word ${word}`)

    const last = await until(
      () =>
        calls().find(
          (call) => call.at > inbound.at && call.method === 'editMessageText' && call.ok === true &&
            String(call.chat_id) === String(inbound.chat_id) && call.text?.includes(word) === true,
        ),
      REPLY_TIMEOUT_MS,
      'the finished reply',
    )
    const after = calls().filter((call) => call.at > inbound.at && String(call.chat_id) === String(inbound.chat_id))
    const first = after.find((call) => call.method === 'sendMessage' && call.ok === true && Number(call.result_message_id) === Number(last.message_id))
    const edits = after.filter((call) => call.method === 'editMessageText' && call.ok === true && Number(call.message_id) === Number(last.message_id))

    // One message, sent with the start of the answer and then edited as the rest arrived.
    expect(first, JSON.stringify(after.map(({ method, message_id, result_message_id }) => ({ method, message_id, result_message_id })))).toBeDefined()
    expect(first!.text!.length).toBeLessThan(last.text!.length)
    expect(edits.length).toBeGreaterThanOrEqual(1)
  })

  it('answers in a voice note after /tts on', { timeout: 2 * PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS }, async () => {
    const on = await personSends('/tts on')
    await until(
      () => calls().find((call) => call.at > on.at && call.method === 'sendMessage' && call.ok === true && String(call.chat_id) === String(on.chat_id)),
      REPLY_TIMEOUT_MS,
      'the /tts on answer',
    )
    const word = nonce()
    const inbound = await personSends(`Say hello in one short sentence. ${word}`)

    const voice = await until(
      () =>
        calls().find(
          (call) => call.at > inbound.at && (call.method === 'sendVoice' || call.method === 'sendAudio') &&
            String(call.chat_id ?? call.result_chat_id) === String(inbound.chat_id),
        ),
      REPLY_TIMEOUT_MS,
      'the voice note',
    )
    expect(voice.ok).toBe(true)
  })

  it.skipIf(DEEPGRAM === '')('transcribes an audio note with Deepgram and answers what it said', { timeout: 2 * PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS }, async () => {
    // Answers in text, so the reply shows what the model heard.
    const off = await personSends('/tts off')
    await until(
      () => calls().find((call) => call.at > off.at && call.method === 'sendMessage' && call.ok === true && String(call.chat_id) === String(off.chat_id)),
      REPLY_TIMEOUT_MS,
      'the /tts off answer',
    )
    const word = CODE_WORDS[randomBytes(1)[0]! % CODE_WORDS.length]!
    const speech = await fetch('https://openrouter.ai/api/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${OPENROUTER}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'hexgrad/kokoro-82m',
        voice: 'af_heart',
        response_format: 'mp3',
        input: `Hello. The code word for this test is ${word}. Please reply with the code word only.`,
      }),
    })
    expect(speech.ok).toBe(true)
    const file = join(root, `code-word-${nonce()}.mp3`)
    writeFileSync(file, new Uint8Array(await speech.arrayBuffer()))
    process.stderr.write(`\n>>> send the bot this audio file: ${file}\n`)
    const inbound = await until(
      () => calls().find((call) => call.at > off.at && call.method === 'inbound' && String(call.from_id) === OWNER && (call.audio === true || call.voice === true)),
      PERSON_TIMEOUT_MS,
      'the audio note',
    )

    const reply = await until(
      () =>
        calls().find(
          (call) => call.at > inbound.at && (call.method === 'sendMessage' || call.method === 'editMessageText') && call.ok === true &&
            String(call.chat_id) === String(inbound.chat_id) && call.text?.toLowerCase().includes(word) === true,
        ),
      REPLY_TIMEOUT_MS,
      `a reply naming "${word}"`,
    )
    expect(reply.text?.toLowerCase()).toContain(word)
  })
})
