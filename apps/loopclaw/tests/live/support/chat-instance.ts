import { backupInstance, uploadBackup } from '../../../src/backup/backup.js'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'

import { Agent } from 'loopzero-sdk'

import { toSdkAgentOptions } from '../../../src/agent/create-agent.js'
import { startLoopClaw } from '../../../src/composition.js'
import { createAgentFactory } from '../../../src/control-plane/agent-factory.js'
import { FakeAdapter, messageEvent, waitFor } from '../../fakes.js'
import { liveModelEnv } from './live-model.js'

/**
 * One LoopClaw instance in a process of its own (B-400 T4.1): it starts on the workspace and state
 * directory it is given, sends each `sender=text` pair as a Telegram DM to a real model, prints the
 * replies as one JSON line, and stops. Its own process because the SDK keeps live agents per id in
 * the process: a second instance in the same process is handed the first one's agents, history and
 * all, which is the thing a backup check must not lean on.
 *
 *   node --import tsx chat-instance.ts <workspace> <stateDir> <sender=text>...
 *
 * Some texts are not sent as they are. `@as:<guest>:<text>` is sent by `<guest>`, who is no owner;
 * `@group:<guest>:<text>` is sent by `<guest>` in a group chat (`live-group`), and
 * `@group-quiet:<guest>:<text>` too, but waits only `QUIET_MS` and stands as `(no reply)` when none
 * came; `@await:<words>` sends nothing and waits for a message holding `<words>` (one the instance
 * sends on its own, such as a scheduled answer), which then stands as that turn's reply.
 */
const TURN_TIMEOUT_MS = 110_000
/** The presenter's fixed sentence for a failed turn (`loopzero-presenter`). */
const ERROR_SENTENCE = 'Something went wrong on my side and I could not finish that.'
/** A provider's rate limit fails a turn now and then; it says nothing of a backup, so it is asked again. */
const ATTEMPTS = 3
const RETRY_AFTER_MS = 5_000
const [workspace, stateDir, ...pairs] = process.argv.slice(2)
const GUEST = /^@as:([^:]+):([\s\S]*)$/
const GROUP_GUEST = /^@group(-quiet)?:([^:]+):([\s\S]*)$/
/** The chat a `@group:` turn is sent in. */
const LIVE_GROUP = 'live-group'
/** How long a `@group-quiet:` turn waits before it counts the message as unanswered. */
const QUIET_MS = 15_000
const NO_REPLY = '(no reply)'
const AWAIT_PREFIX = '@await:'
/** How long an `@await:` turn waits: a scheduled run fires on the next minute, then answers. */
const AWAIT_TIMEOUT_MS = 180_000
const turns = pairs.map((pair) => {
  const at = pair.indexOf('=')
  const sender = pair.slice(0, at)
  const text = pair.slice(at + 1)
  const group = GROUP_GUEST.exec(text)
  if (group !== null) return { sender: group[2]!, text: group[3]!, owner: false, group: true, quiet: group[1] !== undefined }
  const guest = GUEST.exec(text)
  return guest === null ? { sender, text, owner: true } : { sender: guest[1]!, text: guest[2]!, owner: false }
})
const signals = new EventEmitter()
let exited = false
// The one platform is a stand-in (decision B-369); `composition-fixtures.ts` is not used here
// because it registers a vitest hook, and this file runs outside vitest.
// When each message went out (Unix ms), in the order of `telegram.sent`: a check of how far apart
// scheduled answers came reads it (LOOPCLAW_LIVE_SENT_TIMES_FILE).
const sentAt: number[] = []
const telegram = new FakeAdapter('telegram', {
  send: async () => (sentAt.push(Date.now()), { ok: true, messageId: `sent-${String(sentAt.length)}` }),
})
// A check of outbound attachments needs a stand-in that takes them, as the real Telegram adapter does.
if (process.env.LOOPCLAW_LIVE_ATTACHMENTS_FILE) Object.defineProperty(telegram, 'supportsAttachments', { value: true })
// What the platform was shown besides messages: the typing indicator and the reactions, in order.
const shown: string[] = []
telegram.startTyping = async () => void shown.push('typing')
telegram.react = async (_channel, _message, emoji) => (shown.push(`react:${emoji}`), { ok: true, messageId: 'reaction' })
// Every per-platform and display setting of the check is passed on as it is named.
// A check of scheduled runs (`/loop`) needs the workers' factory `main.ts` passes; every other
// check keeps the throwing one, so an agent built where none should be still fails it.
const workers =
  process.env.LOOPCLAW_LIVE_WORKERS === 'on'
    ? { importFreeAgentFactory: createAgentFactory(process.env, (options) => Agent.create(toSdkAgentOptions({ ...options, local: { ...options.local, cwd: workspace } }))) }
    : {}
const perPlatform = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^LOOPCLAW_(TYPING|ACK_REACTION|THINKING|DISPLAY)(_|$)/.test(name)))
const app = await startLoopClaw({
  env: {
    LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
    ...liveModelEnv(),
    LOOPCLAW_PORT: '0',
    LOOPCLAW_WORKSPACE: workspace,
    LOOPCLAW_STATE_DIR: stateDir,
    LOOPCLAW_TELEGRAM_TOKEN: 'live-stand-in-telegram-token',
    LOOPCLAW_OWNERS: [...new Set(turns.filter((turn) => turn.owner).map((turn) => `telegram:${turn.sender}`))].join(','),
    LOOPCLAW_DM_POLICY: 'allowlist',
    // Settings a check turns on for its instance; unset leaves each at the product's default.
    LOOPCLAW_TRANSCRIPTS: process.env.LOOPCLAW_TRANSCRIPTS,
    // PostgreSQL storage of the sessions (OC-131), passed on as named.
    LOOPCLAW_DATABASE: process.env.LOOPCLAW_DATABASE,
    // Named agents, their routes and the template exception of the owner's direct chat (OC-130),
    // with the variable a template's MCP server reads, passed on as named.
    LOOPCLAW_AGENTS: process.env.LOOPCLAW_AGENTS,
    LOOPCLAW_ROUTES: process.env.LOOPCLAW_ROUTES,
    LOOPCLAW_TEMPLATE_OWNER_CHAT: process.env.LOOPCLAW_TEMPLATE_OWNER_CHAT,
    VAULT_TOKEN: process.env.VAULT_TOKEN,
    LOOPCLAW_COMPACT_AT: process.env.LOOPCLAW_COMPACT_AT,
    LOOPCLAW_MEMORY: process.env.LOOPCLAW_MEMORY,
    LOOPCLAW_IMAGE_MODEL: process.env.LOOPCLAW_IMAGE_MODEL,
    ...perPlatform,
    LOOPCLAW_MODEL_FALLBACK: process.env.LOOPCLAW_MODEL_FALLBACK,
    LOOPCLAW_MODEL_KEYS: process.env.LOOPCLAW_MODEL_KEYS,
    LOOPCLAW_FAST_MODEL: process.env.LOOPCLAW_FAST_MODEL,
    LOOPCLAW_LOOP_PACING_MIN: process.env.LOOPCLAW_LOOP_PACING_MIN,
    LOOPCLAW_GROUP_ACTIVATION: process.env.LOOPCLAW_GROUP_ACTIVATION,
    // The speech providers and personas of `/tts` (OC-105), passed on as named.
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^LOOPCLAW_TTS_/.test(name))),
    // Shared agent guidance (OC-124) and the personal skill library (OC-140), passed on as named.
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^LOOPCLAW_(AGENT_GUIDANCE_|SKILL_LIBRARY$)/.test(name))),
    // The GitHub (OC-141) and Hugging Face (OC-156) toolsets and their tokens, passed on as named.
    // Without the token the tools read the anonymous API, whose 60 requests an hour per address a
    // shared CI runner has often spent already.
    LOOPCLAW_GITHUB: process.env.LOOPCLAW_GITHUB,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    LOOPCLAW_HUGGINGFACE: process.env.LOOPCLAW_HUGGINGFACE,
    HF_TOKEN: process.env.HF_TOKEN,
    // xAI code execution (OC-157) and the key that pays for it, passed on as named.
    LOOPCLAW_XAI_CODE_EXECUTION: process.env.LOOPCLAW_XAI_CODE_EXECUTION,
    LOOPCLAW_XAI_CODE_EXECUTION_MODEL: process.env.LOOPCLAW_XAI_CODE_EXECUTION_MODEL,
    XAI_API_KEY: process.env.XAI_API_KEY,
    // Tool search (OC-145) and skill search (OC-139), passed on as named.
    LOOPCLAW_TOOL_SEARCH: process.env.LOOPCLAW_TOOL_SEARCH,
    LOOPCLAW_SKILL_SEARCH: process.env.LOOPCLAW_SKILL_SEARCH,
  },
  agentFactory: () => {
    throw new Error('the /control factory must not build a chat agent')
  },
  ...workers,
  builders: (configured) => configured.map(({ platform }) => ({ platform, build: () => telegram })),
  signals,
  exit: () => {
    exited = true
  },
  streams: [process.stderr],
})
await app.loop.ready
const replies: string[] = []
async function ask(sender: string, text: string): Promise<string> {
  const before = telegram.sent.length
  await telegram.deliver(messageEvent('telegram', text, sender))
  await waitFor(() => telegram.sent.length > before, TURN_TIMEOUT_MS, `the reply to "${text}"`)
  return telegram.sent[before]!.text
}

/** Send `text` from `sender` in the live group; a quiet turn waits `QUIET_MS` and may stand unanswered. */
async function askInGroup(sender: string, text: string, quiet: boolean): Promise<string> {
  const before = telegram.sent.length
  const event = messageEvent('telegram', text, sender)
  await telegram.deliver({ ...event, channel: { id: LIVE_GROUP, type: 'group' } } as typeof event)
  if (!quiet) {
    await waitFor(() => telegram.sent.length > before, TURN_TIMEOUT_MS, `the group reply to "${text}"`)
    return telegram.sent[before]!.text
  }
  // Timed on purpose: a message the policy drops leaves no trace to wait for.
  await new Promise((resolve) => setTimeout(resolve, QUIET_MS))
  return telegram.sent[before]?.text ?? NO_REPLY
}

for (const turn of turns) {
  if ('group' in turn) {
    replies.push(await askInGroup(turn.sender, turn.text, turn.quiet === true))
    continue
  }
  if (turn.text.startsWith(AWAIT_PREFIX)) {
    const words = turn.text.slice(AWAIT_PREFIX.length)
    // Only a message sent from here on counts: the reply that set it up may quote the words.
    const from = telegram.sent.length
    const holding = () => telegram.sent.slice(from).find((message) => message.text.includes(words))
    await waitFor(() => holding() !== undefined, AWAIT_TIMEOUT_MS, `a message holding "${words}"`)
    replies.push(holding()!.text)
    continue
  }
  let reply = await ask(turn.sender, turn.text)
  for (let attempt = 1; attempt < ATTEMPTS && reply === ERROR_SENTENCE; attempt += 1) {
    // Timed on purpose: a rate limit clears with time, and no condition here says when.
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS))
    reply = await ask(turn.sender, turn.text)
  }
  replies.push(reply)
}
if (process.env.LOOPCLAW_LIVE_BACKUP_DIR) {
  await backupInstance({ LOOPCLAW_STATE_DIR: stateDir, LOOPCLAW_WORKSPACE: workspace }, process.env.LOOPCLAW_LIVE_BACKUP_DIR, { homeDir: process.env.HOME!, live: true })
  await uploadBackup(process.env.LOOPCLAW_LIVE_BACKUP_DIR, process.env.LOOPCLAW_BACKUP_TARGET!, process.env.LOOPCLAW_BACKUP_TOKEN)
}
if (process.env.LOOPCLAW_LIVE_ATTACHMENTS_FILE) {
  // What every sent message carried, by kind, type, size and first bytes: enough to tell a real image from a stub.
  const carried = telegram.sent.map((message) =>
    (message.attachments ?? []).map((attachment) => ({
      kind: attachment.kind,
      mediaType: attachment.mediaType,
      bytes: attachment.data instanceof Uint8Array ? attachment.data.byteLength : attachment.data.size,
      head: attachment.data instanceof Uint8Array ? Buffer.from(attachment.data.subarray(0, 8)).toString('hex') : 'stream',
    })),
  )
  writeFileSync(process.env.LOOPCLAW_LIVE_ATTACHMENTS_FILE, JSON.stringify(carried))
}
// Every message the platform was sent, progress lines included, in order.
if (process.env.LOOPCLAW_LIVE_SENT_TIMES_FILE)
  writeFileSync(process.env.LOOPCLAW_LIVE_SENT_TIMES_FILE, JSON.stringify(telegram.sent.map((message, index) => ({ text: message.text, at: sentAt[index] }))))
if (process.env.LOOPCLAW_LIVE_SENT_FILE) writeFileSync(process.env.LOOPCLAW_LIVE_SENT_FILE, JSON.stringify(telegram.sent.map((message) => message.text)))
if (process.env.LOOPCLAW_LIVE_SHOWN_FILE) writeFileSync(process.env.LOOPCLAW_LIVE_SHOWN_FILE, JSON.stringify(shown))
signals.emit('SIGTERM')
await waitFor(() => exited, 40_000, 'LoopClaw to stop')
process.stdout.write(`${JSON.stringify(replies)}\n`)
process.exit(0)
