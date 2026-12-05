import { isAbsolute, join } from 'node:path'

import { createCommandRegistry, defineCommand } from 'loopzero-agents/commands'
import { maskSecrets } from 'loopzero-gateway'
import type { BasePlatformAdapter, GatewayContext, GatewayHandler, MessageEvent } from 'loopzero-gateway'
import { StreamingReply } from 'loopzero-gateway'
import { DEFAULT_ACCOUNT, accountOf, parseChannelKey, withAccount } from 'loopzero-host/channel-accounts'
import {
  createProgressDraft,
  createSessionLauncher,
  describeChat,
  openProgressCards,
  openSessionProjects,
  openSessionSnoozes,
  progressCardTool,
  readSnoozeTime,
  SessionError,
  sameChat,
  sessionProjectTool,
  sessionsCreateTool,
  sessionSnoozeTool,
  type OpenedSession,
  type ProgressCards,
  type ProjectDefinition,
  type SessionChat,
  type SessionProjects,
  type SessionSnoozes,
  type ToolSessionResolver,
} from 'loopzero-host/sessions'
import type { AgentOutputEvent } from 'loopzero-presenter'
import type { CustomTool } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { OPENSHELL_VARIABLES, openShellNameIsFixed, readOpenShellMode, readSandboxBackend, runsShellRemotely } from '../sandbox/sandbox-mode.js'

/**
 * LoopClaw's wiring of the framework's session capabilities (`loopzero-host/sessions`): which
 * settings turn them on, where their state lives, which chats a session may be created in, and how
 * a chat's messages, commands and turns reach them. The capabilities themselves are the framework's.
 */

/** What `LOOPCLAW_SESSION_TOOLS`, `LOOPCLAW_SESSION_CHATS`, `LOOPCLAW_PROJECTS` and `LOOPCLAW_PROGRESS_CARD` say. */
export interface SessionFeatureSettings {
  /** `LOOPCLAW_SESSION_TOOLS=on`: the owner's direct chat and `/control` get the session tools. */
  readonly tools: boolean
  /** `LOOPCLAW_SESSION_CHATS`: chats besides the requester's own where a session may be created. */
  readonly chats: readonly SessionChat[]
  /** `LOOPCLAW_PROJECTS`: the projects a session may move into. */
  readonly projects: readonly ProjectDefinition[]
  /** `LOOPCLAW_PROGRESS_CARD=on`: a long turn shows one progress message, edited as it moves. */
  readonly progressCard: boolean
  /** `LOOPCLAW_OWNERS`, by platform: who a session created in a chat speaks as. */
  readonly ownersByPlatform: ReadonlyMap<string, readonly string[]>
}

type Env = Readonly<Record<string, string | undefined>>

function onOff(env: Env, variable: string): boolean {
  const value = env[variable]?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError(`${variable} must be on or off`, { variable })
}

function entries(env: Env, variable: string): string[] {
  return (env[variable] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function ownersOf(env: Env): Map<string, string[]> {
  const owners = new Map<string, string[]>()
  for (const entry of entries(env, 'LOOPCLAW_OWNERS')) {
    const at = entry.indexOf(':')
    if (at < 1) continue
    const platform = entry.slice(0, at).trim()
    owners.set(platform, [...(owners.get(platform) ?? []), entry.slice(at + 1).trim()])
  }
  return owners
}

function readChats(env: Env, owners: ReadonlyMap<string, readonly string[]>): SessionChat[] {
  const variable = 'LOOPCLAW_SESSION_CHATS'
  return entries(env, variable).map((entry) => {
    const [target = '', channelType = '', ...rest] = entry.split(':')
    const channelId = rest.join(':')
    const shape = `${variable} entries must be <platform>[@<account>]:<dm|group|thread>:<channelId>`
    let platform: string
    let account: string | undefined
    try {
      ;({ platform, account } = parseChannelKey(target))
    } catch {
      throw new LoopClawConfigError(shape, { variable })
    }
    if (channelId === '' || !['dm', 'group', 'thread'].includes(channelType)) {
      throw new LoopClawConfigError(shape, { variable })
    }
    if ((owners.get(platform) ?? []).length === 0) {
      throw new LoopClawConfigError(`${variable} names a ${platform} chat, but LOOPCLAW_OWNERS names no owner on ${platform}`, { variable })
    }
    return { platform, channelId, channelType: channelType as SessionChat['channelType'], ...(account === undefined ? {} : { account }) }
  })
}

function readProjects(env: Env): ProjectDefinition[] {
  const variable = 'LOOPCLAW_PROJECTS'
  return entries(env, variable).map((entry) => {
    const at = entry.indexOf('=')
    const id = entry.slice(0, at).trim()
    const directory = entry.slice(at + 1).trim()
    if (at < 1 || !isAbsolute(directory)) {
      throw new LoopClawConfigError(`${variable} entries must be <id>=<absolute directory>`, { variable })
    }
    return { id, directory }
  })
}

/** Read the session settings once, at start; the first bad value throws a `LoopClawConfigError` naming its variable. */
export function readSessionFeatureSettings(env: Env): SessionFeatureSettings {
  const tools = onOff(env, 'LOOPCLAW_SESSION_TOOLS')
  const ownersByPlatform = ownersOf(env)
  const chats = readChats(env, ownersByPlatform)
  const projects = readProjects(env)
  if (!tools && (chats.length > 0 || projects.length > 0)) {
    const variable = chats.length > 0 ? 'LOOPCLAW_SESSION_CHATS' : 'LOOPCLAW_PROJECTS'
    throw new LoopClawConfigError(`${variable} needs LOOPCLAW_SESSION_TOOLS=on`, { variable })
  }
  const backend = projects.length > 0 ? readSandboxBackend(env) : undefined
  if (backend === 'ssh') {
    throw new LoopClawConfigError(
      'LOOPCLAW_PROJECTS needs a local sandbox backend: over ssh the tools see the remote directory, not the project',
      { variable: 'LOOPCLAW_PROJECTS' },
    )
  }
  if (backend === 'openshell' && readOpenShellMode(env) === 'mirror') {
    // Mirrored: the project directory is copied into a sandbox of its own around every command.
    if (openShellNameIsFixed(env)) {
      throw new LoopClawConfigError(
        `LOOPCLAW_PROJECTS needs one OpenShell sandbox per project; ${OPENSHELL_VARIABLES.name} names one sandbox every project would share`,
        { variable: 'LOOPCLAW_PROJECTS' },
      )
    }
  } else if (backend !== undefined && runsShellRemotely(backend)) {
    throw new LoopClawConfigError(
      `LOOPCLAW_PROJECTS needs a local sandbox backend: over ${backend} the shell runs on another machine, which never sees the project`,
      { variable: 'LOOPCLAW_PROJECTS' },
    )
  }
  return { tools, chats, projects, progressCard: onOff(env, 'LOOPCLAW_PROGRESS_CARD'), ownersByPlatform }
}

/** What the reply handler drives for one turn: the run's events in, the summary out. */
export interface TurnProgress {
  /** Feed one output event; `true` when the card showed it, so no separate progress line is sent. */
  onOutput(output: AgentOutputEvent): boolean
  finish(outcome: { readonly failed: boolean }): Promise<void>
}

/** The chat sessions' part the features act through (`chatSessions`). */
export interface FeatureChatSessions {
  readonly keyOf: (event: MessageEvent) => string
  readonly reset: (event: MessageEvent) => Promise<void>
  readonly sessionIdOf: (event: MessageEvent) => string
  readonly rebuildKey: (key: string) => void
  readonly isOwner: (event: MessageEvent) => boolean
}

export interface SessionFeaturesOptions {
  readonly settings: SessionFeatureSettings
  readonly workspace: string
  readonly sessions: FeatureChatSessions
  /** The started adapter of a platform's account; absent account: the default one (OC-81). */
  readonly adapterFor: (platform: string, account?: string) => BasePlatformAdapter | undefined
  /** The handler a created session's first message is answered by: the chat's own. */
  readonly handler: () => GatewayHandler
  readonly secrets: readonly string[]
  readonly incognito: boolean
  readonly write: (line: string) => void
}

export interface SessionFeatures {
  readonly settings: SessionFeatureSettings
  readonly snoozes: SessionSnoozes
  readonly cards: ProgressCards
  readonly projects: SessionProjects | undefined
  /** The tools of an owner's direct-chat session `key` in `event`'s chat; none unless `LOOPCLAW_SESSION_TOOLS=on`. */
  chatTools(key: string, event: MessageEvent): CustomTool[]
  /** The tools a `/control` agent holds: sessions named by key, chats named outright. */
  controlTools(): CustomTool[]
  /** What a session bound to a project is told; `undefined` outside a project. */
  contextFor(key: string): string | undefined
  /** The directory a project session's tools are rooted at; `undefined` outside a project. */
  projectDirectory(key: string): string | undefined
  /** The chat handler with snooze cancelling and `/snooze`, `/project` answered first. */
  wrap(handler: GatewayHandler): GatewayHandler
  /** The progress card of one turn; `undefined` when off or when the chat cannot edit a message. */
  turnProgress(event: MessageEvent): TurnProgress | undefined
  start(): void
  stop(): void
}

/** The `/help` lines of `/snooze` and `/project`. */
export const SESSION_COMMAND_DESCRIPTIONS = [
  { name: 'snooze', usage: '/snooze [30m|2h|1d|time|off] [note]', description: 'put this conversation aside until then; a reminder brings it back (owner only)' },
  { name: 'project', usage: '/project [id]', description: 'the project this conversation works on, or move it into one (owner only)' },
] as const

export const SNOOZE_USAGE_REPLY = 'Usage: /snooze <30m|2h|1d|ISO time with zone> [note] | /snooze off | /snooze'
const OWNER_ONLY = 'Only an owner can ask for that, in a direct message.'
const ROUTING = { caseInsensitive: true, stripBotSuffix: true, anyWhitespace: true } as const
const TOOL_PREVIEW_CHARS = 80

function previewOf(input: unknown): string {
  const text = typeof input === 'string' ? input : (JSON.stringify(input) ?? '')
  return text.replace(/\s+/g, ' ').trim()
}

/** The chat an event was written in, with the account that received it when that is a labelled one (OC-81). */
function chatOf(event: MessageEvent): SessionChat {
  const account = accountOf(event)
  return {
    platform: event.platform,
    channelId: event.channel.id,
    channelType: event.channel.type,
    ...(account === DEFAULT_ACCOUNT ? {} : { account }),
  }
}

/**
 * Open the session features over `options.workspace`'s `.loopclaw` directory: `snoozes.json`,
 * `progress-cards.json` and `projects.json`, with the project checkouts in `<workspace>/project-worktrees`.
 */
export function openSessionFeatures(options: SessionFeaturesOptions): SessionFeatures {
  const { settings, sessions, write } = options
  const state = join(options.workspace, '.loopclaw')
  const mask = (text: string): string => maskSecrets(text, options.secrets)
  const deliver = async (chat: SessionChat, text: string) => {
    // A chat stored with no account (before accounts existed) is the default account's (OC-81).
    const adapter = options.adapterFor(chat.platform, chat.account)
    if (adapter === undefined) return { ok: false, error: { code: 'not_connected' } }
    return adapter.sendMessage({ channel: { id: chat.channelId, type: chat.channelType }, text: mask(text), format: 'plain' })
  }
  const snoozes = openSessionSnoozes({ file: join(state, 'snoozes.json'), deliver, write })
  const cards = openProgressCards({ file: join(state, 'progress-cards.json') })
  const projects =
    settings.projects.length === 0
      ? undefined
      : // The checkouts sit outside `.loopclaw`, which the file tools may not enter.
        openSessionProjects({ projects: settings.projects, file: join(state, 'projects.json'), worktreesDir: join(options.workspace, 'project-worktrees') })
  // The chat each session key was last spoken in, and by whom: a tool names a session by key.
  const known = new Map<string, { chat: SessionChat; senderId: string }>()
  const note = (key: string, event: MessageEvent): void => {
    known.set(key, { chat: chatOf(event), senderId: event.sender.id })
  }

  /** A message as `senderId` would send it in `chat`, so the session key and options come out as for a real one. */
  const eventIn = (chat: SessionChat, senderId: string, text: string): MessageEvent =>
    withAccount({
      id: `loopclaw-session-${String(Date.now())}`,
      platform: chat.platform,
      sender: { id: senderId },
      channel: { id: chat.channelId, type: chat.channelType },
      text,
      receivedAt: Date.now(),
      // The platform's own block: nothing on this path reads it, and no platform sent this message.
      [chat.platform]: { raw: null },
    } as unknown as MessageEvent, chat.account ?? DEFAULT_ACCOUNT)
  const senderFor = (chat: SessionChat): string => {
    const remembered = [...known.values()].find((entry) => sameChat(entry.chat, chat))
    if (remembered !== undefined) return remembered.senderId
    const owners = settings.ownersByPlatform.get(chat.platform) ?? []
    const own = chat.channelType === 'dm' ? owners.find((owner) => owner === chat.channelId) : undefined
    const sender = own ?? owners[0]
    if (sender === undefined) throw new SessionError('target_not_allowed', `no owner is named on ${chat.platform}`)
    return sender
  }
  const launcher = createSessionLauncher({
    allowedChats: (origin) => [...(origin === undefined ? [] : [origin]), ...settings.chats],
    open: async (chat): Promise<OpenedSession> => {
      const event = eventIn(chat, senderFor(chat), '')
      await sessions.reset(event)
      await cards.clear(sessions.keyOf(event))
      return { sessionKey: sessions.keyOf(event), sessionId: sessions.sessionIdOf(event) }
    },
    start: async (chat, _opened, message) => {
      // The message speaks as the owner: a chat command in it would run with the owner's authority.
      if (/^[/!]/.test(message)) throw new Error('a first message may not be a chat command')
      const adapter = options.adapterFor(chat.platform, chat.account)
      if (adapter === undefined) throw new Error(`${describeChat(chat)} is not connected`)
      const event = eventIn(chat, senderFor(chat), message)
      const ctx: GatewayContext = {
        event,
        reply: (text, replyOptions) =>
          adapter.sendMessage({
            channel: event.channel,
            text,
            ...(replyOptions?.format === undefined ? {} : { format: replyOptions.format }),
            ...(replyOptions?.attachments === undefined ? {} : { attachments: replyOptions.attachments }),
          }),
        stream: (streamOptions) => new StreamingReply(adapter, { channel: event.channel, ...streamOptions }),
      }
      void options
        .handler()(event, ctx)
        .catch((error: unknown) =>
          write(`sessions: the first turn of the session created in ${describeChat(chat)} failed: ${error instanceof Error ? error.message : String(error)}`),
        )
    },
  })
  const knownSession: ToolSessionResolver = ({ sessionKey }) => {
    if (sessionKey === undefined) return undefined
    const found = known.get(sessionKey)
    return found === undefined ? undefined : { sessionKey, chat: found.chat }
  }
  const ownSession =
    (key: string, chat: SessionChat): ToolSessionResolver =>
    (call) =>
      call.sessionKey === undefined || call.sessionKey === key ? { sessionKey: key, chat } : knownSession(call)
  const moved = (key: string): void => sessions.rebuildKey(key)

  const commandsFor = (snoozeOf: (event: MessageEvent) => string) =>
    createCommandRegistry<{ event: MessageEvent; ctx: GatewayContext }>(
      [
        defineCommand<{ event: MessageEvent; ctx: GatewayContext }>({
          name: 'snooze',
          description: SESSION_COMMAND_DESCRIPTIONS[0].description,
          arg: 'optional',
          run: async (arg, { event, ctx }) => {
            await ctx.reply(await answerSnooze(arg.trim(), event, snoozeOf(event)), { format: 'plain' })
          },
        }),
        defineCommand<{ event: MessageEvent; ctx: GatewayContext }>({
          name: 'project',
          description: SESSION_COMMAND_DESCRIPTIONS[1].description,
          arg: 'optional',
          run: async (arg, { event, ctx }) => {
            await ctx.reply(await answerProject(arg.trim(), sessions.keyOf(event)), { format: 'plain' })
          },
        }),
      ],
      ROUTING,
    )
  const answerSnooze = async (arg: string, event: MessageEvent, key: string): Promise<string> => {
    if (!sessions.isOwner(event)) return OWNER_ONLY
    if (arg === '') {
      const held = snoozes.get(key)
      return held === undefined ? 'This conversation is not snoozed.' : `Snoozed until ${new Date(held.until).toISOString()}${held.note === undefined ? '' : `: ${held.note}`}.`
    }
    if (arg.toLowerCase() === 'off') return (await snoozes.wake(key)) ? 'Snooze cancelled.' : 'This conversation is not snoozed.'
    const [when = '', ...rest] = arg.split(/\s+/)
    try {
      const until = readSnoozeTime(/^\d{4}-/.test(when) ? { until: when } : { duration: when }, Date.now())
      const noteText = rest.join(' ').trim()
      const chat = chatOf(event)
      const snooze = await snoozes.snooze({ sessionKey: key, chat, until, ...(noteText === '' ? {} : { note: noteText }) })
      return `Snoozed until ${new Date(snooze.until).toISOString()}. A reminder will bring this conversation back; a message from you cancels it.`
    } catch (error) {
      if (error instanceof SessionError) return `${error.message}\n${SNOOZE_USAGE_REPLY}`
      throw error
    }
  }
  const answerProject = async (arg: string, key: string): Promise<string> => {
    if (projects === undefined) return 'No project is registered; name them in LOOPCLAW_PROJECTS.'
    const binding = projects.bindingOf(key)
    if (arg === '') {
      const listed = (await projects.list()).map((project) => `- ${project.id}${project.name === project.id ? '' : ` (${project.name})`}`)
      const where = binding === undefined ? 'This conversation works on no project.' : `This conversation works on ${binding.projectId} in ${binding.directory}${binding.branch === undefined ? '' : ` (branch ${binding.branch})`}.`
      return [where, 'Projects:', ...listed].join('\n')
    }
    try {
      const made = await projects.move(key, arg)
      moved(key)
      return `This conversation now works on ${made.projectId} in ${made.directory}${made.branch === undefined ? '' : ` (branch ${made.branch})`}, from the next message.`
    } catch (error) {
      if (error instanceof SessionError) return error.message
      throw error
    }
  }

  return {
    settings,
    snoozes,
    cards,
    projects,
    chatTools(key, event) {
      note(key, event)
      if (!settings.tools) return []
      const chat = known.get(key)!.chat
      const resolve = ownSession(key, chat)
      return [
        sessionsCreateTool({
          launcher,
          originOf: () => chat,
          ...(settings.chats.length === 0 ? {} : { describeTargets: settings.chats.map(describeChat).join(', ') }),
        }),
        sessionSnoozeTool({ snoozes, resolve }),
        // OpenClaw removes the tool once the conversation is bound: it moves only once.
        ...(projects === undefined || projects.bindingOf(key) !== undefined
          ? []
          : [sessionProjectTool({ projects, resolve, onMoved: (binding) => moved(binding.sessionKey) })]),
        progressCardTool({ cards, resolve }),
      ]
    },
    controlTools() {
      if (!settings.tools) return []
      return [
        sessionsCreateTool({
          launcher,
          originOf: () => undefined,
          ...(settings.chats.length === 0 ? {} : { describeTargets: settings.chats.map(describeChat).join(', ') }),
        }),
        sessionSnoozeTool({ snoozes, resolve: knownSession }),
        ...(projects === undefined ? [] : [sessionProjectTool({ projects, resolve: knownSession, onMoved: (binding) => moved(binding.sessionKey) })]),
      ]
    },
    contextFor: (key) => projects?.contextFor(key),
    projectDirectory: (key) => projects?.bindingOf(key)?.directory,
    wrap(handler) {
      const registry = commandsFor(sessions.keyOf)
      return async (event, ctx) => {
        const key = sessions.keyOf(event)
        note(key, event)
        const text = event.text.trim()
        if (settings.tools) {
          const routed = await registry.dispatch(text, { event, ctx })
          if (routed.kind === 'command') return
        }
        // A person writing again is back: the snooze asked for before this message ends.
        if (await snoozes.userMessage(key, Date.now())) write(`sessions: the snooze of session ${key} ended with a new message`)
        await handler(event, ctx)
      }
    },
    turnProgress(event) {
      if (!settings.progressCard) return undefined
      // The card is sent and edited by the account that received the message (OC-81).
      const adapter = options.adapterFor(event.platform, accountOf(event))
      if (adapter === undefined || !adapter.capabilities.edit) return undefined
      const key = sessions.keyOf(event)
      const channel = event.channel
      const draft = createProgressDraft({
        send: (text) => adapter.sendMessage({ channel, text: mask(text), format: 'plain' }),
        edit: (id, text) => adapter.editMessage(id, { channel, text: mask(text), format: 'plain' }),
        ...(adapter.capabilities.maxMessageChars === undefined ? {} : { maxChars: adapter.capabilities.maxMessageChars }),
        ...(cards.read(key) === undefined ? {} : { card: cards.read(key)! }),
        onError: (error) => write(`progress card: ${event.platform}: stopped updating (${error.code})`),
      })
      const unsubscribe = cards.subscribe(key, (card) => draft.card(card))
      return {
        onOutput(output) {
          if (output.type === 'tool-call') {
            draft.toolStarted(output.callId, output.name, options.incognito ? undefined : previewOf(output.input).slice(0, TOOL_PREVIEW_CHARS * 4))
            return true
          }
          if (output.type === 'tool-result') {
            draft.toolFinished(output.callId, output.isError === true || output.refusal !== undefined)
            return true
          }
          if (output.type === 'partial-tool-call') return true
          if (output.type === 'status' && !options.incognito) draft.headline(output.detail === undefined ? output.status : `${output.status}: ${output.detail}`)
          return false
        },
        async finish(outcome) {
          unsubscribe()
          await draft.finish(outcome)
        },
      }
    },
    start: () => snoozes.start(),
    stop: () => snoozes.stop(),
  }
}
