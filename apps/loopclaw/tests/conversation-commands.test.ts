/** `/fork`, `/btw`, `/export`, `/loop`, `/allowlist` and `/fast` on a channel, through the reply handler. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createJobStore, createScheduler } from 'loopzero-agents/tools'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import {
  ConversationError,
  createChatLoops,
  createSessionModelSwitch,
  LOOP_USAGE,
  openRuntimeAllowlist,
  type ChatLoops,
  type ForkedConversation,
} from 'loopzero-host/chat-commands'
import type { ModelSelection, SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ALLOWLIST_FIXED_REPLY,
  BTW_FAILED_REPLY,
  BTW_USAGE_REPLY,
  EXPORT_EMPTY_REPLY,
  FAST_UNSET_REPLY,
  FAST_USAGE_REPLY,
  FORK_BUSY_REPLY,
  FORK_EMPTY_REPLY,
  LOOPS_OFF_REPLY,
} from '../src/channels/conversation-commands.js'
import { allowlistEntryOf } from '../src/authorization/policy.js'
import { OWNER_ONLY_REPLY } from '../src/channels/owner-commands.js'
import { createReplyHandler, type ReplyHandlerOptions } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { assistant, deferred, FakeAgent, finished, messageEvent, waitFor } from './fakes.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const tempDir = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-conversation-commands-'))
  roots.push(root)
  return root
}

const HISTORY: SessionMessage[] = [
  { role: 'user', text: 'The codeword is QUOKKA.' },
  { role: 'assistant', text: 'Noted.' },
]

interface Setup {
  readonly messages?: readonly SessionMessage[]
  readonly fork?: (event: MessageEvent) => Promise<ForkedConversation>
  readonly askAside?: (event: MessageEvent, prompt: string) => Promise<string>
  readonly loops?: () => ChatLoops | undefined
  readonly allowlist?: NonNullable<ReplyHandlerOptions['conversationCommands']>['allowlist']
  readonly fastModel?: string
  /** The workspace `/export` writes in. Default: a fresh temporary folder. */
  readonly workspace?: string
  readonly frames?: ConstructorParameters<typeof FakeAgent>[0]['frames']
  readonly secrets?: readonly string[]
  /** The turn's stream holds until this settles: a turn that is still running. */
  readonly before?: Promise<void>
}

function setup(options: Setup = {}) {
  const agent = new FakeAgent({
    frames: options.frames ?? [assistant('from the model'), finished()],
    ...(options.before === undefined ? {} : { before: options.before }),
  })
  const sendOptions: unknown[] = []
  // The agent as the session's: what each send carried is kept, then the fake answers. Like an SDK
  // agent, it goes on running on the model a send named.
  const recording = {
    model: { id: 'openrouter/main-model' } as ModelSelection,
    send: (text: never, sendOpts?: { model?: ModelSelection }) => {
      sendOptions.push(sendOpts)
      if (sendOpts?.model !== undefined) recording.model = sendOpts.model
      return agent.send(text, sendOpts as never)
    },
  }
  const asides: string[] = []
  const forks: MessageEvent[] = []
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> =>
      work({ agent: recording as never, release: () => undefined }),
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    conversationCommands: {
      conversation: {
        read: async () => options.messages ?? HISTORY,
        fork: options.fork ?? (async (event) => (forks.push(event), { file: '/fork.jsonl', messages: 2 })),
        askAside: options.askAside ?? (async (_event, prompt) => (asides.push(prompt), 'Lisbon.')),
        workspace: options.workspace ?? tempDir(),
      },
      ...(options.loops === undefined ? {} : { loops: options.loops }),
      ...(options.allowlist === undefined ? {} : { allowlist: options.allowlist }),
      fast: {
        models: options.fastModel === undefined ? undefined : createSessionModelSwitch(options.fastModel),
        primary: 'openrouter/main-model',
        keyOf: (event) => `${event.platform}:${event.channel.id}`,
      },
      isOwner: (event) => event.sender.id === 'owner',
    },
  })
  const replies: string[] = []
  const call = async (text: string, sender = 'owner'): Promise<void> => {
    const event = messageEvent('telegram', text, sender)
    const ctx: GatewayContext = { event, reply: async (reply) => (replies.push(String(reply)), { ok: true, messageId: 'm' }) }
    await handler(event, ctx)
  }
  return { call, agent, replies, asides, forks, sendOptions }
}

describe('/fork on a channel', () => {
  it('moves the chat to a fork of its conversation and says so, with no model turn', async () => {
    const t = setup()

    await t.call('/fork')

    expect(t.forks).toHaveLength(1)
    expect(t.replies).toEqual(['Forked this conversation with its 2 messages. From here on you are talking in the fork; the original was not changed.'])
    expect(t.agent.sent).toEqual([])
  })

  it('says there is nothing to fork when the conversation has no message', async () => {
    const t = setup({ fork: async () => Promise.reject(new ConversationError('no_history', 'nothing')) })

    await t.call('/fork')

    expect(t.replies).toEqual([FORK_EMPTY_REPLY])
  })

  it('waits for the running turn rather than copying half of it', async () => {
    const gate = deferred<void>()
    const t = setup({ frames: [assistant('slow answer'), finished()], before: gate.promise })
    const running = t.call('a long question')
    await waitFor(() => t.agent.sent.length === 1, 2_000, 'the long turn to start')

    await t.call('/fork')
    gate.resolve()
    await running

    expect(t.forks).toEqual([])
    expect(t.replies[0]).toBe(FORK_BUSY_REPLY)
  })
})

describe('/btw on a channel', () => {
  it('answers from an agent apart from the session, with the conversation as context', async () => {
    const t = setup()

    await t.call('/btw which animal was the codeword?')

    expect(t.replies).toEqual(['Lisbon.'])
    expect(t.asides).toHaveLength(1)
    expect(t.asides[0]).toContain('You: The codeword is QUOKKA.')
    expect(t.asides[0]).toContain('Side question: which animal was the codeword?')
    expect(t.agent.sent).toEqual([])
  })

  it('answers to /side as well, and gives the usage to a bare one', async () => {
    const t = setup()

    await t.call('/side what now?')
    await t.call('/btw')

    expect(t.replies).toEqual(['Lisbon.', BTW_USAGE_REPLY])
  })

  it('masks a configured value out of the answer', async () => {
    const t = setup({ askAside: async () => 'the key is sk-secret-123', secrets: ['sk-secret-123'] })

    await t.call('/btw what is the key?')

    expect(t.replies[0]).not.toContain('sk-secret-123')
  })

  it('tells the person when the answer failed, then passes the error on', async () => {
    const t = setup({ askAside: async () => Promise.reject(new Error('provider down')) })

    await expect(t.call('/btw anything?')).rejects.toThrow('provider down')
    expect(t.replies).toEqual([BTW_FAILED_REPLY])
  })
})

describe('/export on a channel', () => {
  it('writes the conversation as an HTML file in the workspace and says where, with no model turn', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export')

    const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.$/.exec(t.replies[0]!)?.[1]
    expect(path, t.replies[0]).toBeDefined()
    const html = readFileSync(join(workspace, path!), 'utf8')
    expect(html).toContain('The codeword is QUOKKA.')
    expect(html).toContain('Noted.')
    expect(t.agent.sent).toEqual([])
  })

  it('writes to the path the owner names inside the workspace', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export exports/today.html')

    expect(t.replies).toEqual([`Exported this conversation (2 messages) to ${join('exports', 'today.html')} in the workspace.`])
    expect(readFileSync(join(workspace, 'exports', 'today.html'), 'utf8')).toContain('QUOKKA')
  })

  it("refuses a path outside the workspace or inside the instance's own state, writing nothing", async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export ../outside.html')
    await t.call('/export .loopclaw/sessions.html')

    expect(t.replies[0]).toBe('../outside.html is not inside the workspace.')
    expect(t.replies[1]).toBe(".loopclaw/sessions.html is inside .loopclaw, which holds the app's own state.")
  })

  it('masks a configured value out of the exported file', async () => {
    const workspace = tempDir()
    const t = setup({ workspace, secrets: ['QUOKKA'], messages: HISTORY })

    await t.call('/export chat.html')

    const html = readFileSync(join(workspace, 'chat.html'), 'utf8')
    expect(html).not.toContain('QUOKKA')
    expect(html).toContain('The codeword is')
  })

  it('says so when the conversation has no message yet', async () => {
    const t = setup({ messages: [] })

    await t.call('/export')

    expect(t.replies).toEqual([EXPORT_EMPTY_REPLY])
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export', 'stranger')

    expect(t.replies).toEqual([OWNER_ONLY_REPLY])
    expect(readdirSync(workspace)).toEqual([])
  })
})

/** The loops over the real scheduler and job store of `loopzero-agents`, its timer never started. */
function realLoops(): { loops: ChatLoops; file: string } {
  const file = join(tempDir(), 'schedules.json')
  const scheduler = createScheduler({
    store: createJobStore(file),
    run: async () => ({ ok: true, text: 'unused' }),
    deliver: async () => ({ ok: true }),
    write: () => undefined,
  })
  return { loops: createChatLoops({ scheduler }), file }
}

describe('/loop on a channel', () => {
  it('starts, lists and stops a loop of this chat, kept in the job store', async () => {
    const { loops, file } = realLoops()
    const t = setup({ loops: () => loops })

    await t.call('/loop 5m tell me the time')
    const id = /Started loop (loop-[0-9a-f]+)/.exec(t.replies[0]!)?.[1]
    const stored = JSON.parse(readFileSync(file, 'utf8')) as unknown
    await t.call('/loop list')
    await t.call(`/loop stop ${id!}`)
    await t.call('/loop')

    expect(id).toBeDefined()
    expect(JSON.stringify(stored)).toContain('*/5 * * * *')
    expect(t.replies[1]).toBe(`Loops in this chat (1):\n- ${id!}: every 5m: tell me the time`)
    expect(t.replies[2]).toBe(`Stopped loop ${id!}.`)
    expect(t.replies[3]).toBe('No loop runs in this chat.')
    expect(t.agent.sent).toEqual([])
  })

  it('lists with status, stops every loop with a bare stop, and gives the usage to help', async () => {
    const { loops } = realLoops()
    const t = setup({ loops: () => loops })

    await t.call('/loop 5m tell me the time')
    await t.call('/loop status')
    await t.call('/loop stop')
    await t.call('/loop help')

    expect(t.replies[1]).toMatch(/^Loops in this chat \(1\):/)
    expect(t.replies[2]).toBe('Stopped 1 loop.')
    expect(t.replies[3]).toBe(LOOP_USAGE)
  })

  it('refuses an interval it cannot keep, naming the ones it can', async () => {
    const t = setup({ loops: () => realLoops().loops })

    await t.call('/loop 7m hi')

    expect(t.replies[0]).toContain('"7m" is not an interval')
    expect(t.replies[0]).toContain('15m')
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const t = setup({ loops: () => realLoops().loops })

    await t.call('/loop 5m hi', 'stranger')

    expect(t.replies).toEqual([OWNER_ONLY_REPLY])
  })

  it('says the scheduler is not running before it has started', async () => {
    const t = setup({ loops: () => undefined })

    await t.call('/loop 5m hi')

    expect(t.replies).toEqual([LOOPS_OFF_REPLY])
  })
})

describe('/allowlist on a channel', () => {
  it('adds and removes a sender, kept in the file, and lists the setting apart', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const runtime = openRuntimeAllowlist(file)
    const t = setup({ allowlist: { fixed: ['telegram:7'], runtime, entryKey: allowlistEntryOf } })

    await t.call('/allowlist add telegram:42')
    await t.call('/allowlist')
    await t.call('/allowlist remove telegram:7')
    await t.call('/allowlist remove telegram:42')

    expect(t.replies).toEqual([
      'Allowed telegram:42.',
      'Allowed senders (2):\n- telegram:7 (LOOPCLAW_ALLOWLIST)\n- telegram:42',
      'telegram:7 is allowed by LOOPCLAW_ALLOWLIST; change that setting to remove it.',
      'Removed telegram:42.',
    ])
    expect(openRuntimeAllowlist(file).list()).toEqual([])
  })

  it('refuses an entry that cannot name an authenticated sender, without quoting the id', async () => {
    const t = setup({ allowlist: { fixed: [], runtime: openRuntimeAllowlist(join(tempDir(), 'allowlist.json')), entryKey: allowlistEntryOf } })

    await t.call('/allowlist add sms:+15550001111')
    await t.call('/allowlist add nowhere:1')
    await t.call('/allowlist add telegram')

    expect(t.replies[0]).toContain('cannot be allowed')
    expect(t.replies[0]).not.toContain('+15550001111')
    expect(t.replies[1]).toContain('"nowhere" is not a platform')
    expect(t.replies[2]).toBe('An entry is platform:senderId, as in telegram:123456.')
  })

  it('shows the setting but changes nothing without a state directory', async () => {
    const t = setup({ allowlist: { fixed: [], runtime: undefined, entryKey: allowlistEntryOf } })

    await t.call('/allowlist add telegram:42')

    expect(t.replies).toEqual([ALLOWLIST_FIXED_REPLY])
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const t = setup({ allowlist: { fixed: ['telegram:7'], runtime: undefined, entryKey: allowlistEntryOf } })

    await t.call('/allowlist', 'stranger')

    expect(t.replies).toEqual([OWNER_ONLY_REPLY])
  })
})

describe('/fast on a channel', () => {
  it("sends this chat's next turns with the fast model, and the default again once it is off", async () => {
    const t = setup({ fastModel: 'openrouter/fast-model', frames: [assistant('a'), finished()] })

    await t.call('/fast')
    await t.call('first question')
    await t.call('/fast off')
    await t.call('second question')
    await t.call('third question')

    expect(t.replies[0]).toBe('This chat now runs on the fast model, openrouter/fast-model.')
    expect(t.sendOptions[0]).toMatchObject({ model: { id: 'openrouter/fast-model' } })
    expect(t.replies[2]).toBe('This chat is back on openrouter/main-model.')
    // The SDK keeps a send's model, so the first turn after /fast off names the chat's own model again.
    expect(t.sendOptions[1]).toMatchObject({ model: { id: 'openrouter/main-model' } })
    expect(t.sendOptions[2]).not.toHaveProperty('model')
  })

  it('leaves the model alone in a chat that did not turn it on', async () => {
    const t = setup({ fastModel: 'openrouter/fast-model' })

    await t.call('a question')

    expect(t.sendOptions[0]).not.toHaveProperty('model')
  })

  it('says how to set a fast model when none is set, and gives the usage to anything but on or off', async () => {
    const unset = setup()
    const set = setup({ fastModel: 'openrouter/fast-model' })

    await unset.call('/fast on')
    await set.call('/fast loud')

    expect(unset.replies).toEqual([FAST_UNSET_REPLY])
    expect(set.replies).toEqual([FAST_USAGE_REPLY])
  })
})
