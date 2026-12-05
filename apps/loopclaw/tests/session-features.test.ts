import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, MessageEvent, OutboundMessage, SendResult } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { openSessionFeatures, readSessionFeatureSettings, type FeatureChatSessions, type SessionFeatures } from '../src/sessions/session-features.js'
import { FakeAdapter, messageEvent, noStream } from './fakes.js'

const roots: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-session-features-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A Telegram stand-in that can edit what it sent, recording each edit. */
class EditingAdapter extends FakeAdapter {
  override readonly supportsEdit = true
  readonly edits: { messageId: string; text: string }[] = []
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    this.edits.push({ messageId, text: out.text })
    return { ok: true, messageId }
  }
}

interface Harness {
  readonly features: SessionFeatures
  readonly adapter: FakeAdapter
  readonly rebuilt: string[]
  readonly resets: string[]
  readonly handled: MessageEvent[]
  readonly lines: string[]
}

function harness(env: Record<string, string>, adapter: FakeAdapter = new FakeAdapter('telegram')): Harness {
  const rebuilt: string[] = []
  const resets: string[] = []
  const handled: MessageEvent[] = []
  const lines: string[] = []
  const keyOf = (event: MessageEvent): string => `${event.platform}:${event.channel.id}:${event.sender.id}`
  const sessions: FeatureChatSessions = {
    keyOf,
    reset: (event) => {
      resets.push(keyOf(event))
      return Promise.resolve()
    },
    sessionIdOf: (event) => `loopclaw-${keyOf(event)}-g1`,
    rebuildKey: (key) => void rebuilt.push(key),
    isOwner: (event) => event.channel.type === 'dm' && event.sender.id === 'owner-1',
  }
  const features = openSessionFeatures({
    settings: readSessionFeatureSettings({ LOOPCLAW_OWNERS: 'telegram:owner-1', ...env }),
    workspace: tempDir(),
    sessions,
    adapterFor: (platform) => (platform === 'telegram' ? adapter : undefined),
    handler: () => async (event) => void handled.push(event),
    secrets: [],
    incognito: false,
    write: (line) => void lines.push(line),
  })
  return { features, adapter, rebuilt, resets, handled, lines }
}

/** Run `text` from `sender` through the wrapped handler; the replies it sent come back. */
async function say(h: Harness, text: string, sender = 'owner-1'): Promise<string[]> {
  const replies: string[] = []
  const event = messageEvent('telegram', text, sender)
  const ctx: GatewayContext = { stream: noStream, event, reply: async (reply) => (replies.push(reply), { ok: true, messageId: 'r' }) }
  await h.features.wrap(async (inner) => void h.handled.push(inner))(event, ctx)
  return replies
}

const parse = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>

describe('readSessionFeatureSettings', () => {
  it('leaves every session feature off when nothing is set', () => {
    const settings = readSessionFeatureSettings({})
    expect(settings).toMatchObject({ tools: false, chats: [], projects: [], progressCard: false })
  })

  it('reads the chats a session may be created in and the projects it may move into', () => {
    const project = tempDir()
    const settings = readSessionFeatureSettings({
      LOOPCLAW_SESSION_TOOLS: 'on',
      LOOPCLAW_OWNERS: 'telegram:owner-1',
      LOOPCLAW_SESSION_CHATS: 'telegram:group:-100200',
      LOOPCLAW_PROJECTS: `notes=${project}`,
      LOOPCLAW_PROGRESS_CARD: 'on',
    })
    expect(settings.chats).toEqual([{ platform: 'telegram', channelType: 'group', channelId: '-100200' }])
    expect(settings.projects).toEqual([{ id: 'notes', directory: project }])
    expect(settings.progressCard).toBe(true)
  })

  it('refuses a session chat on a platform with no owner, naming the variable', () => {
    const read = () => readSessionFeatureSettings({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_SESSION_CHATS: 'slack:group:C1' })
    expect(read).toThrow(LoopClawConfigError)
    expect(read).toThrow(/LOOPCLAW_SESSION_CHATS .*no owner on slack/)
  })

  it('refuses session chats or projects while the session tools are off', () => {
    expect(() => readSessionFeatureSettings({ LOOPCLAW_PROJECTS: `notes=${tempDir()}` })).toThrow(/LOOPCLAW_PROJECTS needs LOOPCLAW_SESSION_TOOLS=on/)
  })

  it('refuses a value other than on or off', () => {
    expect(() => readSessionFeatureSettings({ LOOPCLAW_PROGRESS_CARD: 'yes' })).toThrow(/LOOPCLAW_PROGRESS_CARD must be on or off/)
  })

  it('refuses projects under the ssh sandbox backend, whose tools see another machine', () => {
    expect(() =>
      readSessionFeatureSettings({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${tempDir()}`, LOOPCLAW_SANDBOX_BACKEND: 'ssh' }),
    ).toThrow(/local sandbox backend/)
  })
})

describe('/snooze', () => {
  it('snoozes the owner\'s conversation without a model turn, and a later message ends the snooze', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on' })
    const key = 'telegram:telegram-channel-owner-1:owner-1'
    const [answer] = await say(h, '/snooze 2h call the bank')
    expect(answer).toMatch(/^Snoozed until \d{4}-.*Z\./)
    expect(h.handled).toEqual([])
    expect(h.features.snoozes.get(key)?.note).toBe('call the bank')
    await say(h, 'I am back')
    expect(h.features.snoozes.get(key)).toBeUndefined()
    expect(h.handled.map((event) => event.text)).toEqual(['I am back'])
    h.features.stop()
  })

  it('answers someone who is not an owner that only an owner may snooze', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on' })
    expect(await say(h, '/snooze 1h', 'guest-1')).toEqual(['Only an owner can ask for that, in a direct message.'])
    expect(h.features.snoozes.list()).toEqual([])
  })

  it('answers an unreadable time with the reason and the usage', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on' })
    const [answer] = await say(h, '/snooze soon')
    expect(answer).toContain('Usage: /snooze')
  })

  it('leaves /snooze to the model when the session tools are off', async () => {
    const h = harness({ LOOPCLAW_PROGRESS_CARD: 'on' })
    expect(await say(h, '/snooze 1h')).toEqual([])
    expect(h.handled.map((event) => event.text)).toEqual(['/snooze 1h'])
  })
})

describe('/project', () => {
  it('lists the projects, then moves the conversation into one and reopens its agent', async () => {
    const project = tempDir()
    mkdirSync(join(project, 'src'))
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${project}` })
    const [listed] = await say(h, '/project')
    expect(listed).toContain('This conversation works on no project.')
    expect(listed).toContain('- notes')
    const [moved] = await say(h, '/project notes')
    expect(moved).toContain(`now works on notes in ${project}`)
    const key = 'telegram:telegram-channel-owner-1:owner-1'
    expect(h.rebuilt).toEqual([key])
    expect(h.features.projectDirectory(key)).toBe(project)
    expect(h.features.contextFor(key)).toContain(project)
  })
})

describe('the session tools', () => {
  it('gives an owner\'s chat the four tools, and drops session_project once the session is bound', async () => {
    const project = tempDir()
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${project}` })
    const event = messageEvent('telegram', 'hi', 'owner-1')
    const key = 'telegram:telegram-channel-owner-1:owner-1'
    const tools = h.features.chatTools(key, event)
    expect(tools.map((tool) => tool.name)).toEqual(['sessions_create', 'session_snooze', 'session_project', 'progress_card'])
    const move = tools.find((tool) => tool.name === 'session_project')!
    expect(parse(String(await move.handler({ action: 'move', projectId: 'notes' })))).toMatchObject({ ok: true })
    expect(h.rebuilt).toEqual([key])
    expect(h.features.chatTools(key, event).map((tool) => tool.name)).toEqual(['sessions_create', 'session_snooze', 'progress_card'])
  })

  it('gives no tool while the session tools are off', () => {
    const h = harness({ LOOPCLAW_PROGRESS_CARD: 'on' })
    expect(h.features.chatTools('k', messageEvent('telegram', 'hi', 'owner-1'))).toEqual([])
    expect(h.features.controlTools()).toEqual([])
  })

  it('creates a session in an allowed chat: resets it there and answers the first message through the chat handler', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_SESSION_CHATS: 'telegram:group:-100200' })
    const create = h.features.controlTools().find((tool) => tool.name === 'sessions_create')!
    const result = parse(
      String(await create.handler({ message: 'Draft the agenda', platform: 'telegram', channelType: 'group', channelId: '-100200' })),
    )
    expect(result).toMatchObject({ ok: true, runStarted: true, sessionKey: 'telegram:-100200:owner-1' })
    expect(h.resets).toEqual(['telegram:-100200:owner-1'])
    await vi.waitFor(() => expect(h.handled.map((event) => [event.channel.id, event.channel.type, event.text])).toEqual([['-100200', 'group', 'Draft the agenda']]))
  })

  it('creates the session but starts no turn on a first message that is a chat command', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_SESSION_CHATS: 'telegram:group:-100200' })
    const create = h.features.controlTools().find((tool) => tool.name === 'sessions_create')!
    const result = parse(String(await create.handler({ message: '/elevated on', platform: 'telegram', channelType: 'group', channelId: '-100200' })))
    expect(result).toMatchObject({ ok: true, runStarted: false, runError: 'a first message may not be a chat command' })
    expect(h.handled).toEqual([])
  })

  it('refuses a chat that is neither the caller\'s own nor listed', async () => {
    const h = harness({ LOOPCLAW_SESSION_TOOLS: 'on' })
    const create = h.features.controlTools().find((tool) => tool.name === 'sessions_create')!
    const result = parse(String(await create.handler({ message: 'hi', platform: 'telegram', channelType: 'group', channelId: '-999' })))
    expect(result).toMatchObject({ ok: false, code: 'target_not_allowed' })
    expect(h.resets).toEqual([])
  })
})

describe('the progress card of a turn', () => {
  it('is absent where the adapter cannot edit a message', () => {
    const h = harness({ LOOPCLAW_PROGRESS_CARD: 'on' })
    expect(h.features.turnProgress(messageEvent('telegram', 'hi', 'owner-1'))).toBeUndefined()
  })

  it('takes the tool events of the turn, shows them in one message and ends it as the summary', async () => {
    const adapter = new EditingAdapter('telegram')
    const h = harness({ LOOPCLAW_PROGRESS_CARD: 'on' }, adapter)
    const progress = h.features.turnProgress(messageEvent('telegram', 'hi', 'owner-1'))!
    expect(progress.onOutput({ type: 'tool-call', callId: 'c1', name: 'read_file', input: { path: 'a.md' } } as never)).toBe(true)
    expect(progress.onOutput({ type: 'text-delta', delta: 'x' } as never)).toBe(false)
    await vi.waitFor(() => expect(adapter.sent).toHaveLength(1), { timeout: 4000 })
    expect(adapter.sent[0]!.text).toContain('read_file')
    expect(progress.onOutput({ type: 'tool-result', callId: 'c1', name: 'read_file', output: 'ok' } as never)).toBe(true)
    await progress.finish({ failed: false })
    expect(adapter.sent).toHaveLength(1)
    expect(adapter.edits.at(-1)!.text).toBe('Done · 1 tool call\nTools: read_file')
  })
})
