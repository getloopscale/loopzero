/** `/fork`, `/btw`, `/export`, `/loop`, `/allowlist` and `/fast` on a channel, through the reply handler. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createJobStore, createScheduler } from 'loopzero-agents/tools'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import { openAccountPairingStore } from 'loopzero-host/channel-access'
import {
  ConversationError,
  createChatLoops,
  createSenderNames,
  createSessionModelSwitch,
  LOOP_USAGE,
  openRuntimeAllowlist,
  type ChatLoops,
  type ConversationContext,
  type ConversationMessage,
  type ForkedConversation,
  type RuntimeAllowlist,
} from 'loopzero-host/chat-commands'
import type { ModelSelection, SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ALLOWLIST_FIXED_REPLY,
  ALLOWLIST_USAGE_REPLY,
  BTW_FAILED_REPLY,
  BTW_USAGE_REPLY,
  EXPORT_CONTEXT_UNKNOWN_LINE,
  EXPORT_EMPTY_REPLY,
  FAST_MODE_UNOFFERED_REPLY,
  FAST_UNSET_REPLY,
  FAST_USAGE_REPLY,
  FORK_BUSY_REPLY,
  FORK_EMPTY_REPLY,
  LOOPS_OFF_REPLY,
} from '../src/channels/conversation-commands.js'
import { allowlistEntryOf, allowlistPlatforms } from '../src/authorization/policy.js'
import { OWNER_ONLY_REPLY } from '../src/channels/owner-commands.js'
import { createReplyHandler, type ReplyHandlerOptions } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { assistant, deferred, FakeAgent, finished, messageEvent, waitFor, noStream } from './fakes.js'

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

/** What the session was opened with, as `conversationContextOf` reads it. */
const CONTEXT: ConversationContext = {
  systemPrompt: 'You are LoopClaw.',
  tools: [{ name: 'web_search', description: 'Search the web.', parameters: { type: 'object' } }],
}
/** The second line of an `/export` reply for {@link CONTEXT}. */
const CONTEXT_LINE = 'System prompt: 17 chars. Tools: 1.'

interface Setup {
  readonly messages?: readonly ConversationMessage[]
  readonly fork?: (event: MessageEvent) => Promise<ForkedConversation>
  readonly askAside?: (event: MessageEvent, prompt: string) => Promise<string>
  readonly loops?: () => ChatLoops | undefined
  readonly allowlist?: NonNullable<ReplyHandlerOptions['conversationCommands']>['allowlist']
  readonly fastModel?: string
  /** The tier `/fast` asks for, as the start sets it for a provider that has one. */
  readonly fastTier?: 'priority'
  /** The workspace `/export` writes in. Default: a fresh temporary folder. */
  readonly workspace?: string
  readonly frames?: ConstructorParameters<typeof FakeAgent>[0]['frames']
  readonly secrets?: readonly string[]
  /** The turn's stream holds until this settles: a turn that is still running. */
  readonly before?: Promise<void>
  /** What the session was opened with; `null`: not known (default {@link CONTEXT}). */
  readonly context?: ConversationContext | null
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
        context: () => (options.context === null ? undefined : (options.context ?? CONTEXT)),
        sessionOf: (event) => ({ sessionId: `loopclaw-${event.channel.id}-g0`, sessionKey: `${event.platform}:${event.channel.id}`, model: 'openrouter/main-model' }),
      },
      ...(options.loops === undefined ? {} : { loops: options.loops }),
      ...(options.allowlist === undefined ? {} : { allowlist: options.allowlist }),
      fast: {
        models:
          options.fastModel === undefined && options.fastTier === undefined
            ? undefined
            : createSessionModelSwitch({
                ...(options.fastModel === undefined ? {} : { model: options.fastModel }),
                ...(options.fastTier === undefined ? {} : { serviceTier: options.fastTier }),
              }),
        primary: 'openrouter/main-model',
        keyOf: (event) => `${event.platform}:${event.channel.id}`,
      },
      isOwner: (event) => event.sender.id === 'owner',
    },
  })
  const replies: string[] = []
  const call = async (text: string, sender = 'owner'): Promise<void> => {
    const event = messageEvent('telegram', text, sender)
    const ctx: GatewayContext = { stream: noStream, event, reply: async (reply) => (replies.push(String(reply)), { ok: true, messageId: 'm' }) }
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

    const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.\n/.exec(t.replies[0]!)?.[1]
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

    expect(t.replies).toEqual([`Exported this conversation (2 messages) to ${join('exports', 'today.html')} in the workspace.\n${CONTEXT_LINE}`])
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

  it('writes the system prompt and the tool list into the file, and counts them in the reply', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export chat.html')

    expect(t.replies[0]!.split('\n')[1]).toBe(CONTEXT_LINE)
    const html = readFileSync(join(workspace, 'chat.html'), 'utf8')
    expect(html).toContain('You are LoopClaw.')
    expect(html).toContain('web_search')
    expect(html).toContain('Search the web.')
  })

  it('says the system prompt and tools are not known for a session that has not opened', async () => {
    const t = setup({ context: null })

    await t.call('/export chat.html')

    expect(t.replies[0]!.split('\n')[1]).toBe(EXPORT_CONTEXT_UNKNOWN_LINE)
  })

  it('masks a configured value held by the system prompt or a tool result', async () => {
    const workspace = tempDir()
    const secret = 'sk-or-v1-0123456789abcdef'
    const t = setup({
      workspace,
      secrets: [secret],
      context: { systemPrompt: `Call the API with ${secret}.`, tools: [] },
      messages: [
        { role: 'user', text: 'read the key' },
        { role: 'user', text: '[tool result]', parts: [{ type: 'tool_result', toolUseId: 't1', content: `KEY=${secret}` }] },
      ],
    })

    await t.call('/export chat.html')

    const html = readFileSync(join(workspace, 'chat.html'), 'utf8')
    expect(html).not.toContain(secret)
    expect(html).toContain('Call the API with')
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export', 'stranger')

    expect(t.replies).toEqual([OWNER_ONLY_REPLY])
    expect(readdirSync(workspace)).toEqual([])
  })
})

/** A turn with one tool call, as the session's transcript holds it. */
const TOOL_TURN: SessionMessage[] = [
  { role: 'user', text: 'What is the tide?' },
  { role: 'assistant', text: '[tool call] tide_table', parts: [{ type: 'tool_use', id: 'call-1', name: 'tide_table', input: { port: 'Santos' } }] },
  { role: 'user', text: '[tool result]', parts: [{ type: 'tool_result', toolUseId: 'call-1', content: 'high tide 06:10' }] },
  { role: 'assistant', text: 'High tide is at 06:10.' },
]

describe('/export-trajectory on a channel', () => {
  /** The folder a reply names, read back as its manifest and its events. */
  const bundleOf = (workspace: string, reply: string) => {
    const folder = /to the folder (\S+) in the workspace\./.exec(reply)?.[1]
    expect(folder, reply).toBeDefined()
    const at = join(workspace, folder!)
    return {
      folder: folder!,
      manifest: JSON.parse(readFileSync(join(at, 'manifest.json'), 'utf8')) as { eventCount: number; warnings?: { code: string; rows: number[] }[] },
      events: readFileSync(join(at, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string; sessionKey: string; modelId: string; ts?: string; timestampMissing?: true }),
    }
  }

  it('writes the conversation as a trajectory folder with a manifest in the workspace and says where, with no model turn', async () => {
    const workspace = tempDir()
    const t = setup({ workspace, messages: TOOL_TURN })

    await t.call('/export-trajectory')

    expect(t.replies[0]).toMatch(
      /^Exported the trajectory of this conversation \(6 events from 4 messages\) to the folder trajectory-exports\/loopclaw-trajectory-[\w-]+ in the workspace\.\n/,
    )
    const { manifest, events } = bundleOf(workspace, t.replies[0]!)
    expect(manifest.eventCount).toBe(6)
    expect(events.map((event) => event.type)).toEqual(['context.compiled', 'user.message', 'assistant.message', 'tool.call', 'tool.result', 'assistant.message'])
    expect(events[0]).toMatchObject({ sessionKey: 'telegram:telegram-channel-owner', modelId: 'openrouter/main-model' })
    expect(t.agent.sent).toEqual([])
  })

  it('gives each event the time of its message, and says how many messages had none', async () => {
    const workspace = tempDir()
    const t = setup({
      workspace,
      messages: [
        { role: 'user', text: 'from before times were kept' },
        { role: 'assistant', text: 'kept', timestamp: '2026-12-02T08:00:00.000Z' },
      ],
    })

    await t.call('/export-trajectory')

    expect(t.replies[0]).toMatch(/\nMessages with no recorded time: 1; their events carry no ts\.$/)
    const { manifest, events } = bundleOf(workspace, t.replies[0]!)
    expect(events.slice(1).map((event) => [event.ts, event.timestampMissing])).toEqual([
      [undefined, true],
      ['2026-12-02T08:00:00.000Z', undefined],
    ])
    expect(manifest.warnings).toEqual([expect.objectContaining({ code: 'missing_timestamp', rows: [1] })])
  })

  it('answers to /trajectory as well, writing to the folder the owner names', async () => {
    const workspace = tempDir()
    const t = setup({ workspace, messages: TOOL_TURN })

    await t.call('/trajectory traces/today')

    expect(t.replies[0]).toMatch(/^Exported the trajectory of this conversation \(6 events from 4 messages\) to the folder traces\/today in the workspace\./)
    expect(readFileSync(join(workspace, 'traces', 'today', 'events.jsonl'), 'utf8')).toContain('"tool.call"')
  })

  it('masks a configured value held by the system prompt or a tool result', async () => {
    const workspace = tempDir()
    const secret = 'sk-or-v1-0123456789abcdef'
    const t = setup({
      workspace,
      secrets: [secret],
      context: { systemPrompt: `Call the API with ${secret}.`, tools: [] },
      messages: [
        { role: 'assistant', text: '', parts: [{ type: 'tool_use', id: 'c', name: 'read_env', input: {} }] },
        { role: 'user', text: '', parts: [{ type: 'tool_result', toolUseId: 'c', content: `KEY=${secret}` }] },
      ],
    })

    await t.call('/export-trajectory trace')

    for (const name of readdirSync(join(workspace, 'trace'))) {
      expect(readFileSync(join(workspace, 'trace', name), 'utf8')).not.toContain(secret)
    }
    expect(readFileSync(join(workspace, 'trace', 'system-prompt.txt'), 'utf8')).toContain('Call the API with')
  })

  it('refuses an absolute folder, writing nothing', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export-trajectory /tmp/trace')

    expect(t.replies).toEqual(['/tmp/trace is not a folder name relative to the workspace.'])
    expect(readdirSync(workspace)).toEqual([])
  })

  it('refuses a folder that already exists rather than writing into an earlier export', async () => {
    const workspace = tempDir()
    mkdirSync(join(workspace, 'trace'))
    const t = setup({ workspace })

    await t.call('/export-trajectory trace')

    expect(t.replies).toEqual(['trace already exists; name a new folder so no earlier export is overwritten.'])
    expect(readdirSync(join(workspace, 'trace'))).toEqual([])
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const workspace = tempDir()
    const t = setup({ workspace })

    await t.call('/export-trajectory', 'stranger')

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

  it('refuses an interval under 30 seconds, naming the range it keeps', async () => {
    const t = setup({ loops: () => realLoops().loops })

    await t.call('/loop 10s hi')

    expect(t.replies[0]).toBe('"10s" is not an interval a recurring prompt can keep; use a number and a unit from 30s to 7d, such as 30s, 5m, 2h or 1d.')
  })

  it('starts a 30-second loop, kept in the job store as an @every job', async () => {
    const { loops, file } = realLoops()
    const t = setup({ loops: () => loops })

    await t.call('/loop 30s check the deploy')
    const id = /Started loop (loop-[0-9a-f]+)/.exec(t.replies[0]!)?.[1]
    await t.call('/loop status')

    expect(t.replies[0]).toBe(`Started loop ${id!}: every 30s I will answer "check the deploy" here. Stop it with /loop stop ${id!}.`)
    expect(JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))).toContain('"cron":"@every 30s"')
    expect(t.replies[1]).toBe(`Loops in this chat (1):\n- ${id!}: every 30s: check the deploy`)
  })

  it('starts a self-paced loop when no interval is given, and says how it paces itself', async () => {
    const { loops, file } = realLoops()
    const t = setup({ loops: () => loops })

    await t.call('/loop watch the deploy')
    const id = /Started loop (loop-[0-9a-f]+)/.exec(t.replies[0]!)?.[1]
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { jobs: { cron: string; pacing?: unknown }[] }
    await t.call('/loop status')
    await t.call('/loop stop')

    expect(t.replies[0]).toBe(
      `Started loop ${id!}: I will answer "watch the deploy" here, first in 1m, then after a delay I pick each time between 1m and 1h (15m when I pick none). Stop it with /loop stop ${id!}.`,
    )
    expect(stored.jobs[0]).toMatchObject({ cron: '@every 15m', pacing: { minMs: 60_000, maxMs: 3_600_000 } })
    expect(t.replies[1]).toBe(`Loops in this chat (1):\n- ${id!}: self-paced between 1m and 1h: watch the deploy`)
    expect(t.replies[2]).toBe('Stopped 1 loop.')
    expect(t.agent.sent).toEqual([])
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

/** `/allowlist` as composition wires it: the policy's platforms and its entry rule. */
const allowlistAccess = (fixed: readonly string[], runtime: RuntimeAllowlist | undefined) => ({
  fixed,
  runtime,
  channels: allowlistPlatforms(),
  entryKey: (platform: string, senderId: string) => allowlistEntryOf(`${platform}:${senderId}`),
  settings: { dmPolicy: 'allowlist', groupActivation: 'mention' },
  // Telegram runs a second bot account here; the other platforms are not started.
  accountsOf: (platform: string) => (platform === 'telegram' ? ['default', 'alerts'] : []),
})

describe('/allowlist on a channel', () => {
  it('adds a sender of the current channel to the direct-message scope when the entry names neither', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const runtime = openRuntimeAllowlist(file)
    const t = setup({ allowlist: allowlistAccess([], runtime) })

    await t.call('/allowlist add 42')

    expect(t.replies).toEqual(['Allowed telegram:42 in direct messages.'])
    expect(openRuntimeAllowlist(file).list('dm', 'default')).toEqual(['telegram:42'])
    expect(openRuntimeAllowlist(file).list('group', 'default')).toEqual([])
  })

  it('adds a sender to the group scope only, on the channel --channel names', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const t = setup({ allowlist: allowlistAccess([], openRuntimeAllowlist(file)) })

    await t.call('/allowlist add group U123 --channel slack')

    expect(t.replies).toEqual(['Allowed slack:U123 in groups.'])
    expect(openRuntimeAllowlist(file).list('group', 'default')).toEqual(['slack:U123'])
    expect(openRuntimeAllowlist(file).list('dm', 'default')).toEqual([])
  })

  it('still takes a platform:senderId entry, and removes it from the scope it names', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const t = setup({ allowlist: allowlistAccess([], openRuntimeAllowlist(file)) })

    await t.call('/allowlist add telegram:42')
    await t.call('/allowlist add telegram:42')
    await t.call('/allowlist remove group telegram:42')
    await t.call('/allowlist remove telegram:42')

    expect(t.replies).toEqual([
      'Allowed telegram:42 in direct messages.',
      'telegram:42 was already allowed in direct messages.',
      'telegram:42 was not allowed in groups.',
      'Removed telegram:42 from direct messages.',
    ])
    expect(openRuntimeAllowlist(file).list('dm', 'default')).toEqual([])
  })

  it("lists the current channel's entries of a scope, the setting's marked, with the DM policy and group activation", async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    await runtime.add('telegram:42', 'dm', 'default')
    await runtime.add('telegram:43', 'group', 'default')
    await runtime.add('slack:U1', 'dm', 'default')
    const t = setup({ allowlist: allowlistAccess(['telegram:7'], runtime) })

    await t.call('/allowlist')
    await t.call('/allowlist all')
    await t.call('/allowlist group --channel slack')

    expect(t.replies).toEqual([
      'Allowlist for telegram\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:7 (LOOPCLAW_ALLOWLIST), telegram:42',
      'Allowlist for telegram\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:7 (LOOPCLAW_ALLOWLIST), telegram:42\nGroups: telegram:7 (LOOPCLAW_ALLOWLIST), telegram:43',
      'Allowlist for slack\nDM policy: allowlist\nGroup activation: mention\nGroups: (none)',
    ])
  })

  it("leaves an entry of LOOPCLAW_ALLOWLIST to that setting", async () => {
    const t = setup({ allowlist: allowlistAccess(['telegram:7'], openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))) })

    await t.call('/allowlist add 7')
    await t.call('/allowlist remove group 7')

    expect(t.replies).toEqual([
      'telegram:7 is already allowed by LOOPCLAW_ALLOWLIST.',
      'telegram:7 is allowed by LOOPCLAW_ALLOWLIST; change that setting to remove it.',
    ])
  })

  it('refuses a sender on a platform that does not authenticate it, as LOOPCLAW_OWNERS does, without quoting the id', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const t = setup({ allowlist: allowlistAccess([], openRuntimeAllowlist(file)) })

    await t.call('/allowlist add sms:+15550001111')
    await t.call('/allowlist add group --channel irc somenick')

    for (const reply of t.replies) expect(reply).toContain('cannot be allowed')
    expect(t.replies[0]).not.toContain('+15550001111')
    expect(t.replies[1]).not.toContain('somenick')
    expect(openRuntimeAllowlist(file).list('dm', 'default')).toEqual([])
    expect(openRuntimeAllowlist(file).list('group', 'default')).toEqual([])
  })

  it('refuses an unknown channel, an unsupported option and a change in both scopes', async () => {
    const t = setup({ allowlist: allowlistAccess([], openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))) })

    await t.call('/allowlist add 42 --channel nowhere')
    await t.call('/allowlist add 42 --force')
    await t.call('/allowlist add all 42')
    await t.call('/allowlist add')

    expect(t.replies[0]).toContain('"nowhere" is not a channel')
    expect(t.replies[1]).toContain('--force')
    expect(t.replies[2]).toBe('/allowlist add and remove take the scope dm or group.')
    expect(t.replies[3]).toBe(ALLOWLIST_USAGE_REPLY)
  })

  it('adds a sender to the account --account names, and lists that account alone', async () => {
    const file = join(tempDir(), 'allowlist.json')
    const runtime = openRuntimeAllowlist(file)
    const t = setup({ allowlist: allowlistAccess([], runtime) })

    await t.call('/allowlist add 42 --account alerts')
    await t.call('/allowlist list --account alerts')
    await t.call('/allowlist list')

    expect(t.replies).toEqual([
      'Allowed telegram:42 in direct messages on account alerts.',
      'Allowlist for telegram (account alerts)\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:42',
      'Allowlist for telegram\nDM policy: allowlist\nGroup activation: mention\nDirect messages: (none)',
    ])
    expect(runtime.admitted('dm', 'alerts')).toEqual(['telegram:42'])
    expect(runtime.admitted('dm', 'default')).toEqual([])
  })

  it('refuses an account the platform does not run, naming the ones it does', async () => {
    const t = setup({ allowlist: allowlistAccess([], openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))) })

    await t.call('/allowlist add 42 --account work')

    expect(t.replies).toEqual(['telegram has no account "work"; its accounts are default, alerts.'])
  })

  it('lists an entry from before accounts as one of every account, and removes it on the default account', async () => {
    const file = join(tempDir(), 'allowlist.json')
    writeFileSync(file, JSON.stringify({ version: 2, dm: ['telegram:9'], group: [] }))
    const runtime = openRuntimeAllowlist(file)
    const t = setup({ allowlist: allowlistAccess([], runtime) })

    await t.call('/allowlist list --account alerts')
    await t.call('/allowlist add 9 --account alerts')
    await t.call('/allowlist remove 9 --account alerts')
    await t.call('/allowlist remove 9')

    expect(t.replies).toEqual([
      'Allowlist for telegram (account alerts)\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:9 (every account)',
      'telegram:9 is already allowed in direct messages on every account.',
      'telegram:9 is allowed on every account of telegram; remove it on the default account.',
      'Removed telegram:9 from direct messages.',
    ])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 2, dm: [], group: [] })
  })

  it('shows the name each sender last wrote with under --resolve', async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    await runtime.add('telegram:42', 'dm', 'default')
    await runtime.add('telegram:43', 'dm', 'default')
    const names = createSenderNames()
    names.record({ ...messageEvent('telegram', 'hi', '42'), sender: { id: '42', displayName: 'Ada' } } as MessageEvent)
    const t = setup({ allowlist: { ...allowlistAccess([], runtime), names } })

    await t.call('/allowlist --resolve')

    expect(t.replies).toEqual(['Allowlist for telegram\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:42 (Ada), telegram:43\nNames: the ones senders wrote with since the start; telegram offers no user lookup here.'])
  })

  it('asks the platform for the names under --resolve where its adapter has a lookup, and says so', async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    await runtime.add('telegram:42', 'dm', 'default')
    await runtime.add('telegram:43', 'dm', 'default')
    await runtime.add('telegram:44', 'dm', 'default')
    const names = createSenderNames()
    names.record({ ...messageEvent('telegram', 'hi', '44'), sender: { id: '44', displayName: 'Seen Only' } } as MessageEvent)
    const asked: string[] = []
    const lookup = (id: string): Promise<string | undefined> => {
      asked.push(id)
      if (id === '44') return Promise.reject(new Error('rate limited'))
      return Promise.resolve(id === '42' ? 'Ada Lovelace' : undefined)
    }
    const t = setup({ allowlist: { ...allowlistAccess([], runtime), names, lookupOf: (platform, account) => (platform === 'telegram' && account === 'default' ? lookup : undefined) } })

    await t.call('/allowlist --resolve')

    expect(asked).toEqual(['42', '43', '44'])
    expect(t.replies).toEqual(['Allowlist for telegram\nDM policy: allowlist\nGroup activation: mention\nDirect messages: telegram:42 (Ada Lovelace), telegram:43, telegram:44 (Seen Only)\nNames: asked telegram; 1 lookup failed, its sender shows the name seen since the start.'])
  })

  it('pairs a sender in the pairing store of the account under --store, and removes the pairing there', async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    const pairing = openAccountPairingStore({ dir: tempDir() })
    const t = setup({ allowlist: { ...allowlistAccess([], runtime), pairing } })

    await t.call('/allowlist add 42 --store')
    await t.call('/allowlist add 42 --store')
    await t.call('/allowlist add 43 --store --account alerts')
    await t.call('/allowlist list --account alerts')
    await t.call('/allowlist remove 42 --store')
    await t.call('/allowlist remove 42 --store')

    expect(t.replies).toEqual([
      'Paired telegram:42 in the pairing store: direct messages.',
      'telegram:42 is already paired in direct messages.',
      'Paired telegram:43 in the pairing store: direct messages on account alerts.',
      'Allowlist for telegram (account alerts)\nDM policy: allowlist\nGroup activation: mention\nDirect messages: (none)\nPaired (pairing store): telegram:43',
      'Removed the pairing of telegram:42 from direct messages.',
      'telegram:42 was not paired in direct messages.',
    ])
    expect(pairing.isPaired('telegram', '43', 'alerts')).toBe(true)
    expect(pairing.isPaired('telegram', '43', 'default')).toBe(false)
    expect(pairing.isPaired('telegram', '42', 'default')).toBe(false)
    expect(runtime.admitted('dm', 'default')).toEqual([])
  })

  it('removes a pairing too when a direct-message entry is removed without --config, as OpenClaw does', async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    const pairing = openAccountPairingStore({ dir: tempDir() })
    await pairing.pair('telegram', '42', 'default')
    await runtime.add('telegram:42', 'dm', 'default')
    const t = setup({ allowlist: { ...allowlistAccess([], runtime), pairing } })

    await t.call('/allowlist remove 42')

    expect(t.replies).toEqual(['Removed telegram:42 from direct messages and from the pairing store.'])
    expect(pairing.isPaired('telegram', '42', 'default')).toBe(false)
  })

  it('writes the allowlist file alone under --config', async () => {
    const runtime = openRuntimeAllowlist(join(tempDir(), 'allowlist.json'))
    const pairing = openAccountPairingStore({ dir: tempDir() })
    const t = setup({ allowlist: { ...allowlistAccess([], runtime), pairing } })

    await t.call('/allowlist add 42 --config')

    expect(t.replies).toEqual(['Allowed telegram:42 in direct messages.'])
    expect(runtime.admitted('dm', 'default')).toEqual(['telegram:42'])
    expect(pairing.isPaired('telegram', '42')).toBe(false)
  })

  it('shows the setting but changes nothing without a state directory', async () => {
    const t = setup({ allowlist: allowlistAccess([], undefined) })

    await t.call('/allowlist add 42')

    expect(t.replies).toEqual([ALLOWLIST_FIXED_REPLY])
  })

  it('answers anyone but an owner with the owner-only line', async () => {
    const t = setup({ allowlist: allowlistAccess(['telegram:7'], undefined) })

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

  it("asks the provider for the priority tier on this chat's own model, as OpenClaw's fast mode does", async () => {
    const t = setup({ fastTier: 'priority', frames: [assistant('a'), finished()] })

    await t.call('/fast on')
    await t.call('/fast status')
    await t.call('first question')
    await t.call('/fast off')
    await t.call('second question')
    await t.call('third question')

    expect(t.replies[0]).toBe("Fast mode is on for this chat: its requests ask the provider for the priority tier.")
    expect(t.replies[1]).toBe('Fast mode is on for this chat.')
    expect(t.sendOptions[0]).toMatchObject({ model: { id: 'openrouter/main-model', serviceTier: 'priority' } })
    expect(t.replies[3]).toBe('Fast mode is off for this chat.')
    // The SDK keeps a send's model, so the first turn after /fast off names the chat's own selection, with no tier.
    expect(t.sendOptions[1]).toEqual(expect.objectContaining({ model: { id: 'openrouter/main-model' } }))
    expect(t.sendOptions[2]).not.toHaveProperty('model')
  })

  it('switches to the fast model and asks for the tier when both are set', async () => {
    const t = setup({ fastModel: 'openrouter/fast-model', fastTier: 'priority', frames: [assistant('a'), finished()] })

    await t.call('/fast on')
    await t.call('a question')
    await t.call('/fast default')

    expect(t.replies[0]).toBe('Fast mode is on for this chat: it runs on openrouter/fast-model and asks the provider for the priority tier.')
    expect(t.sendOptions[0]).toMatchObject({ model: { id: 'openrouter/fast-model', serviceTier: 'priority' } })
    expect(t.replies[2]).toBe('Fast mode is off for this chat: it is back on openrouter/main-model.')
  })

  it('refuses auto and ultrafast, which no provider tier here offers, naming why', async () => {
    const t = setup({ fastTier: 'priority' })

    await t.call('/fast auto')
    await t.call('/fast ultra')
    await t.call('/fast ultrafast')

    expect(t.replies).toEqual([FAST_MODE_UNOFFERED_REPLY, FAST_MODE_UNOFFERED_REPLY, FAST_MODE_UNOFFERED_REPLY])
    expect(t.sendOptions).toEqual([])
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
