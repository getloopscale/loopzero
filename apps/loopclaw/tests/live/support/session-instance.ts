import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import type { MessageEvent, OutboundMessage, SendResult } from 'loopzero-gateway'

import { startLoopClaw } from '../../../src/composition.js'
import { FakeAdapter, messageEvent, waitFor } from '../../fakes.js'

/**
 * One LoopClaw instance with the session features in a process of its own: it starts on the
 * workspace and state directory of the spec, runs its steps against a real model through a
 * Telegram stand-in that can edit what it sent, writes what the platform saw to the result file,
 * and stops. Its own process so a second run on the same directories is a real restart.
 *
 *   node --import tsx session-instance.ts <spec.json> <result.json>
 *
 * A `say` step is one message from `sender` in a chat, and waits for the next message the
 * instance sends to that chat; an `await` step sends nothing and waits for a message in a chat
 * holding `words`, sent at any point of the run (one the instance sends on its own, such as a
 * snooze reminder or a created session's first answer).
 */
export interface SessionInstanceSpec {
  readonly workspace: string
  readonly stateDir: string
  readonly owner: string
  /** Settings passed on as they are, besides the model, the workspace and the owner. */
  readonly env: Readonly<Record<string, string>>
  readonly steps: readonly SessionInstanceStep[]
}

export type SessionInstanceStep =
  | { readonly kind: 'say'; readonly text: string; readonly channelId?: string; readonly channelType?: 'dm' | 'group' }
  | { readonly kind: 'await'; readonly words: string; readonly channelId?: string; readonly timeoutMs: number }
  /** Waits until `file` no longer holds `text`: state the instance writes after a send. */
  | { readonly kind: 'awaitFileWithout'; readonly file: string; readonly text: string; readonly timeoutMs: number }

export interface SessionInstanceResult {
  /** The reply of each `say` step and the message found by each `await` step, in step order. */
  readonly replies: readonly string[]
  readonly sent: readonly { readonly channelId: string; readonly text: string; readonly messageId: string }[]
  readonly edits: readonly { readonly messageId: string; readonly text: string }[]
}

const TURN_TIMEOUT_MS = 150_000

/** The Telegram stand-in, with the edit call the real adapter has. */
class EditingTelegram extends FakeAdapter {
  override readonly supportsEdit = true
  readonly edits: { messageId: string; text: string }[] = []
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    this.edits.push({ messageId, text: out.text })
    return { ok: true, messageId }
  }
}

const [specFile, resultFile] = process.argv.slice(2)
const spec = JSON.parse(readFileSync(specFile!, 'utf8')) as SessionInstanceSpec
const dmChannel = `telegram-channel-${spec.owner}`
const signals = new EventEmitter()
let exited = false
const telegram = new EditingTelegram('telegram')
await startLoopClaw({
  env: {
    LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
    LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    LOOPCLAW_PORT: '0',
    LOOPCLAW_WORKSPACE: spec.workspace,
    LOOPCLAW_STATE_DIR: spec.stateDir,
    LOOPCLAW_TELEGRAM_TOKEN: 'live-stand-in-telegram-token',
    LOOPCLAW_OWNERS: `telegram:${spec.owner}`,
    LOOPCLAW_DM_POLICY: 'allowlist',
    ...spec.env,
  },
  agentFactory: () => {
    throw new Error('the /control factory must not build a chat agent')
  },
  // The tools are rooted in the workspace's files/, as for an instance started there.
  cwd: spec.workspace,
  builders: (configured) => configured.map(({ platform }) => ({ platform, build: () => telegram })),
  signals,
  exit: () => {
    exited = true
  },
  streams: [process.stderr],
}).then((app) => app.loop.ready)

const replies: string[] = []
const inChannel = (channelId: string, from: number) => telegram.sent.slice(from).filter((message) => message.channel.id === channelId)
for (const step of spec.steps) {
  if (step.kind === 'awaitFileWithout') {
    const without = () => !existsSync(step.file) || !readFileSync(step.file, 'utf8').includes(step.text)
    await waitFor(without, step.timeoutMs, `${step.file} without "${step.text}"`)
    continue
  }
  const channelId = step.channelId ?? dmChannel
  const from = telegram.sent.length
  if (step.kind === 'await') {
    // From the start: a created session may answer while the step that created it still runs.
    const holding = () => inChannel(channelId, 0).find((message) => message.text.includes(step.words))
    await waitFor(() => holding() !== undefined, step.timeoutMs, `a message in ${channelId} holding "${step.words}"`)
    replies.push(holding()!.text)
    continue
  }
  const event = {
    ...messageEvent('telegram', step.text, spec.owner),
    id: `live-${String(from)}-${String(Date.now())}`,
    channel: { id: channelId, type: step.channelType ?? 'dm' },
    addressed: true,
  } as MessageEvent
  await telegram.deliver(event)
  // A progress card is sent as "Working ..." and only edited after: the answer is the other message.
  const answer = () => inChannel(channelId, from).find((message) => !message.text.startsWith('Working'))
  await waitFor(() => answer() !== undefined, TURN_TIMEOUT_MS, `the reply to "${step.text}"`)
  replies.push(answer()!.text)
}
const result: SessionInstanceResult = {
  replies,
  sent: telegram.sent.map((message, index) => ({ channelId: message.channel.id, text: message.text, messageId: `sent-${String(index + 1)}` })),
  edits: telegram.edits,
}
writeFileSync(resultFile!, JSON.stringify(result))
signals.emit('SIGTERM')
await waitFor(() => exited, 40_000, 'LoopClaw to stop')
process.exit(0)
