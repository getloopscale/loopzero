import { type CommandDefinition, defineCommand } from 'loopzero-agents/commands'
import { maskSecrets } from 'loopzero-gateway'
import type { MessageEvent } from 'loopzero-gateway'
import {
  ALLOWLIST_USAGE,
  AllowlistCommandError,
  type AllowlistScope,
  allowlistSenderOf,
  askSideQuestion,
  type ChatLoop,
  type ChatLoops,
  type ConversationContext,
  ConversationError,
  ConversationExportError,
  exportConversationHtml,
  exportConversationTrajectory,
  type ForkedConversation,
  LOOP_USAGE,
  parseAllowlistCommand,
  parseLoopCommand,
  RecurringPromptError,
  type RuntimeAllowlist,
  type SessionModelSwitch,
} from 'loopzero-host/chat-commands'
import type { SessionMessage } from 'loopzero-sdk'

import { OWNER_ONLY_REPLY } from './owner-commands.js'

/** The conversation of a message: what `/fork`, `/btw`, `/export` and `/export-trajectory` act on (`chatSessions`). */
export interface ConversationAccess {
  /** The messages so far, oldest first; with `waitForWrites`, once the finished turns are written. */
  readonly read: (event: MessageEvent, options: { readonly waitForWrites: boolean }) => Promise<readonly SessionMessage[]>
  /** Move the session to a fork that starts with the same history. */
  readonly fork: (event: MessageEvent) => Promise<ForkedConversation>
  /** Answer a prompt on an agent apart from the session's own. */
  readonly askAside: (event: MessageEvent, prompt: string) => Promise<string>
  /** Whether a turn of this message's session is running now. */
  readonly busy: (event: MessageEvent) => Promise<boolean>
  /** The instance's workspace: `/export` writes its file there, never in `.loopclaw` or `.loopzero`. */
  readonly workspace: string
  /** The system prompt and tools the session's agent opened with; `undefined` while it has not opened. */
  readonly context: (event: MessageEvent) => ConversationContext | undefined
  /** The session a trajectory is named for, and the model its turns run on. */
  readonly sessionOf: (event: MessageEvent) => { readonly sessionId: string; readonly sessionKey: string; readonly model?: string }
}

/** `/allowlist`: the setting's fixed senders and the store an owner changes at runtime. */
export interface AllowlistAccess {
  /** The keys `LOOPCLAW_ALLOWLIST` admits in direct messages and in groups, access groups resolved. */
  readonly fixed: readonly string[]
  /** Absent without `LOOPCLAW_STATE_DIR`: the list can be shown but not changed. */
  readonly runtime: RuntimeAllowlist | undefined
  /** Every platform an entry's prefix or `--channel` may name (`allowlistPlatforms`). */
  readonly channels: readonly string[]
  /**
   * The sender key of `senderId` on `platform`, or why it cannot be allowed (an unknown platform,
   * one that does not authenticate its sender). The access policy's own rule, passed in so this
   * module words replies and decides nothing about access.
   */
  readonly entryKey: (platform: string, senderId: string) => { readonly key: string } | { readonly refusal: string }
  /** What a listing shows of the policy around the list. */
  readonly settings: { readonly dmPolicy: string; readonly groupActivation: string }
}

/** `/fast`: the second model and the model it switches back from. */
export interface FastModelAccess {
  readonly models: SessionModelSwitch | undefined
  /** `LOOPCLAW_MODEL`. */
  readonly primary: string
  /** The session key the switch is kept by (`chatSessions().keyOf`). */
  readonly keyOf: (event: MessageEvent) => string
}

export interface ConversationCommandOptions {
  readonly conversation?: ConversationAccess
  /** The chat loops, once the scheduler runs; `undefined` before it does. */
  readonly loops?: () => ChatLoops | undefined
  readonly allowlist?: AllowlistAccess
  readonly fast?: FastModelAccess
  /** Who `/export`, `/loop` and `/allowlist` answer: an owner in a direct message. */
  readonly isOwner?: (event: MessageEvent) => boolean
  /** Values no reply may carry. */
  readonly secrets?: readonly string[]
}

export const FORK_BUSY_REPLY = 'A turn is still running; send /fork once it has answered.'
export const FORK_EMPTY_REPLY = 'There is nothing to fork yet: this conversation has no message.'
export const BTW_USAGE_REPLY = 'Usage: /btw <question> (asked aside: it does not join this conversation)'
export const BTW_FAILED_REPLY = 'I could not answer that side question.'
export const EXPORT_EMPTY_REPLY = 'This conversation has no message yet.'
/** The second line of an export reply for a session whose agent has not opened since the start. */
export const EXPORT_CONTEXT_UNKNOWN_LINE = 'System prompt and tools: not known, since this session has not opened since the start.'
/** The second line of a trajectory export reply. */
export const TRAJECTORY_NOTICE_LINE =
  'It holds the system prompt, the tools, and every tool call and result, with configured secrets masked; review it before you share it.'
export const LOOPS_OFF_REPLY = 'The scheduler is not running, so no loop can start here.'
export const ALLOWLIST_USAGE_REPLY = ALLOWLIST_USAGE
export const ALLOWLIST_FIXED_REPLY = 'The allowlist cannot be changed here: set LOOPCLAW_STATE_DIR so it can be kept.'
export const FAST_UNSET_REPLY = 'No fast model is set; name one in LOOPCLAW_FAST_MODEL.'
export const FAST_USAGE_REPLY = 'Usage: /fast [on|off] (switch this chat to the fast model and back)'

/** The title of an exported conversation's page. */
const EXPORT_TITLE = 'Conversation with LoopClaw'
/** The start of an exported file's generated name. */
const EXPORT_FILE_PREFIX = 'loopclaw-conversation'
/** The start of an exported trajectory's generated name. */
const TRAJECTORY_FILE_PREFIX = 'loopclaw-trajectory'
/** The workspace folders that hold the instance's own state, where no export may be written. */
const EXPORT_PROTECTED_DIRS = ['.loopclaw', '.loopzero'] as const

/** The commands of this module as `/help` lists them. */
export const CONVERSATION_COMMAND_DESCRIPTIONS = [
  { name: 'fork', usage: '/fork', description: 'continue in a copy of this conversation, leaving the original as it was' },
  { name: 'btw', usage: '/btw <question>, /side', description: 'ask a side question that does not join this conversation' },
  { name: 'export', usage: '/export [file.html]', description: 'save this conversation, its system prompt and tools as an HTML file in the workspace (owner only)' },
  {
    name: 'export-trajectory',
    usage: '/export-trajectory [file.jsonl], /trajectory',
    description: 'save this conversation as JSONL trajectory events (prompt, tools, calls, results) in the workspace (owner only)',
  },
  { name: 'loop', usage: '/loop [interval] <prompt> | status | stop [<id>|all]', description: 'run a prompt in this chat every 30s to 7d, or self-paced without an interval (owner only)' },
  {
    name: 'allowlist',
    usage: '/allowlist [list|add|remove] [dm|group|all] [--channel <platform>] [<senderId>]',
    description: 'the senders allowed to talk to me in direct messages or in groups, on this chat platform unless --channel names another (owner only)',
  },
  { name: 'fast', usage: '/fast [on|off]', description: 'switch this chat to the fast model and back' },
] as const

const describe = (name: string): string => CONVERSATION_COMMAND_DESCRIPTIONS.find((entry) => entry.name === name)?.description ?? ''

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`

/**
 * The conversation as written so far. The SDK writes a turn's records just after it answers, so
 * with no turn running the read waits for those writes; while one runs, every earlier turn is
 * written already and the running one is not part of the conversation yet, so it reads at once.
 */
async function readSettled(conversation: ConversationAccess, event: MessageEvent): Promise<readonly SessionMessage[]> {
  return conversation.read(event, { waitForWrites: !(await conversation.busy(event)) })
}

async function answerFork(conversation: ConversationAccess, event: MessageEvent): Promise<string> {
  if (await conversation.busy(event)) return FORK_BUSY_REPLY
  try {
    const forked = await conversation.fork(event)
    return `Forked this conversation with its ${plural(forked.messages, 'message')}. From here on you are talking in the fork; the original was not changed.`
  } catch (error) {
    if (error instanceof ConversationError && error.code === 'no_history') return FORK_EMPTY_REPLY
    throw error
  }
}

/**
 * `/export [path]` (OC-105), as OpenClaw's: the conversation as an HTML file in the workspace, and
 * a reply naming the file. A path the export refuses is answered with the reason.
 */
async function answerExport(
  conversation: ConversationAccess,
  event: MessageEvent,
  arg: string,
  mask: (text: string) => string,
): Promise<string> {
  const messages = await readSettled(conversation, event)
  if (messages.length === 0) return EXPORT_EMPTY_REPLY
  const path = arg.trim()
  try {
    const context = conversation.context(event)
    const exported = await exportConversationHtml({
      workspace: conversation.workspace,
      messages,
      title: EXPORT_TITLE,
      filePrefix: EXPORT_FILE_PREFIX,
      protectedDirs: EXPORT_PROTECTED_DIRS,
      redact: mask,
      ...(context === undefined ? {} : { context }),
      ...(path === '' ? {} : { path }),
    })
    const contextLine =
      exported.context === undefined
        ? EXPORT_CONTEXT_UNKNOWN_LINE
        : `System prompt: ${String(exported.context.systemPromptChars)} chars. Tools: ${String(exported.context.tools)}.`
    return `Exported this conversation (${plural(exported.messages, 'message')}) to ${exported.relativePath} in the workspace.\n${contextLine}`
  } catch (error) {
    if (error instanceof ConversationExportError) return `${error.message}.`
    throw error
  }
}

/**
 * `/export-trajectory [path]` (`/trajectory`, OC-105), as OpenClaw's: the conversation as JSONL
 * trajectory events in the workspace (the system prompt and tools, then each message, tool call
 * and tool result), configured secrets masked in every string, and a reply naming the file.
 */
async function answerTrajectory(
  conversation: ConversationAccess,
  event: MessageEvent,
  arg: string,
  mask: (text: string) => string,
): Promise<string> {
  const messages = await readSettled(conversation, event)
  if (messages.length === 0) return EXPORT_EMPTY_REPLY
  const path = arg.trim()
  const context = conversation.context(event)
  const { sessionId, sessionKey, model } = conversation.sessionOf(event)
  try {
    const exported = await exportConversationTrajectory({
      workspace: conversation.workspace,
      messages,
      sessionId,
      sessionKey,
      ...(model === undefined ? {} : { model }),
      filePrefix: TRAJECTORY_FILE_PREFIX,
      protectedDirs: EXPORT_PROTECTED_DIRS,
      redact: mask,
      ...(context === undefined ? {} : { context }),
      ...(path === '' ? {} : { path }),
    })
    return `Exported the trajectory of this conversation (${plural(exported.events, 'event')} from ${plural(exported.messages, 'message')}) to ${exported.relativePath} in the workspace.\n${TRAJECTORY_NOTICE_LINE}`
  } catch (error) {
    if (error instanceof ConversationExportError) return `${error.message}.`
    throw error
  }
}

async function answerLoop(loops: ChatLoops | undefined, event: MessageEvent, arg: string): Promise<string> {
  if (loops === undefined) return LOOPS_OFF_REPLY
  const chat = { platform: event.platform, channelId: event.channel.id }
  let command
  try {
    command = parseLoopCommand(arg)
  } catch (error) {
    if (error instanceof RecurringPromptError) return error.code === 'usage' ? LOOP_USAGE : `${error.message}.`
    throw error
  }
  switch (command.kind) {
    case 'help':
      return LOOP_USAGE
    case 'list': {
      const running = loops.list(chat)
      return running.length === 0
        ? 'No loop runs in this chat.'
        : [`Loops in this chat (${String(running.length)}):`, ...running.map((loop) => `- ${loop.id}: ${describeCadence(loops, loop)}: ${loop.prompt}`)].join('\n')
    }
    case 'stop':
      return (await loops.stop(chat, command.id)) ? `Stopped loop ${command.id}.` : `No loop ${command.id} runs in this chat.`
    case 'stop-all':
      return `Stopped ${plural(await loops.stopAll(chat), 'loop')}.`
    case 'start':
      try {
        const { id } = await loops.start(chat, command.interval, command.prompt)
        return `Started loop ${id}: every ${command.interval.label} I will answer "${command.prompt}" here. Stop it with /loop stop ${id}.`
      } catch (error) {
        if (error instanceof RecurringPromptError) return `${error.message}.`
        throw error
      }
    case 'start-self-paced':
      try {
        const { id } = await loops.startSelfPaced(chat, command.prompt)
        const { minMs, maxMs, defaultMs } = loops.pacing
        return `Started loop ${id}: I will answer "${command.prompt}" here, first in ${duration(minMs)}, then after a delay I pick each time between ${duration(minMs)} and ${duration(maxMs)} (${duration(defaultMs)} when I pick none). Stop it with /loop stop ${id}.`
      } catch (error) {
        if (error instanceof RecurringPromptError) return `${error.message}.`
        throw error
      }
  }
}

/** How often a loop runs, as `/loop status` shows it. */
function describeCadence(loops: ChatLoops, loop: ChatLoop): string {
  if (loop.interval !== 'self-paced') return `every ${loop.interval}`
  const bounds = `self-paced between ${duration(loops.pacing.minMs)} and ${duration(loops.pacing.maxMs)}`
  if (loop.nextRunAt === undefined) return bounds
  return `${bounds}, next run in ${duration(Math.max(0, loop.nextRunAt - Date.now()))}`
}

/** A delay in words a chat reads: `45s`, `15m`, `1h`, rounded to the second or the minute. */
function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${String(seconds)}s`
  if (seconds % 3600 === 0) return `${String(seconds / 3600)}h`
  return `${String(Math.round(seconds / 60))}m`
}

const SCOPE_WORDS: Record<AllowlistScope, string> = { dm: 'direct messages', group: 'groups' }

/** The entries of one platform in one scope: the setting's first, marked, then the runtime ones. */
function entriesOf(allowlist: AllowlistAccess, platform: string, scope: AllowlistScope): string {
  const ofPlatform = (key: string): boolean => key.startsWith(`${platform}:`)
  const fixed = allowlist.fixed.filter(ofPlatform)
  const runtime = (allowlist.runtime?.list(scope) ?? []).filter((key) => ofPlatform(key) && !fixed.includes(key))
  const entries = [...fixed.map((key) => `${key} (LOOPCLAW_ALLOWLIST)`), ...runtime]
  return entries.length === 0 ? '(none)' : entries.join(', ')
}

/**
 * `/allowlist` (OC-105) under OpenClaw's grammar (`parseAllowlistCommand`): a listing of one
 * platform's entries per scope, or an add or a remove in the `dm` or `group` scope. The platform is
 * `--channel`'s, an entry's `platform:` prefix, or the one the command came in on. Whether a sender
 * may be allowed at all is the policy's rule (`entryKey`), which refuses every platform that does
 * not authenticate its sender.
 */
async function answerAllowlist(allowlist: AllowlistAccess, event: MessageEvent, arg: string): Promise<string> {
  try {
    const command = parseAllowlistCommand(arg)
    if (command.action === 'list') {
      const platform = command.channel ?? event.platform
      if (!allowlist.channels.includes(platform)) return `"${platform}" is not a channel here; use one of ${allowlist.channels.join(', ')}.`
      const scopes: AllowlistScope[] = command.scope === 'all' ? ['dm', 'group'] : [command.scope]
      return [
        `Allowlist for ${platform}`,
        `DM policy: ${allowlist.settings.dmPolicy}`,
        `Group activation: ${allowlist.settings.groupActivation}`,
        ...scopes.map((scope) => `${scope === 'dm' ? 'Direct messages' : 'Groups'}: ${entriesOf(allowlist, platform, scope)}`),
      ].join('\n')
    }
    const sender = allowlistSenderOf(command, { currentChannel: event.platform, channels: allowlist.channels })
    if (allowlist.runtime === undefined) return ALLOWLIST_FIXED_REPLY
    const entry = allowlist.entryKey(sender.channel, sender.senderId)
    if ('refusal' in entry) return entry.refusal
    const { key } = entry
    const where = SCOPE_WORDS[command.scope]
    if (command.action === 'add') {
      if (allowlist.fixed.includes(key)) return `${key} is already allowed by LOOPCLAW_ALLOWLIST.`
      return (await allowlist.runtime.add(key, command.scope)) ? `Allowed ${key} in ${where}.` : `${key} was already allowed in ${where}.`
    }
    if (allowlist.fixed.includes(key)) return `${key} is allowed by LOOPCLAW_ALLOWLIST; change that setting to remove it.`
    return (await allowlist.runtime.remove(key, command.scope)) ? `Removed ${key} from ${where}.` : `${key} was not allowed in ${where}.`
  } catch (error) {
    if (error instanceof AllowlistCommandError) return error.message
    throw error
  }
}

function answerFast(fast: FastModelAccess, event: MessageEvent, arg: string): string {
  const { models } = fast
  if (models === undefined) return FAST_UNSET_REPLY
  const choice = arg.trim().toLowerCase()
  if (choice !== '' && choice !== 'on' && choice !== 'off') return FAST_USAGE_REPLY
  const key = fast.keyOf(event)
  const on = choice === '' ? !models.isOn(key) : choice === 'on'
  if (on) models.turnOn(key)
  else models.turnOff(key)
  return on ? `This chat now runs on the fast model, ${models.model}.` : `This chat is back on ${fast.primary}.`
}

/**
 * `/fork`, `/btw` (`/side`), `/export`, `/export-trajectory` (`/trajectory`), `/loop`, `/allowlist`
 * and `/fast`: answered by the instance with no turn of the session's agent. Each exists only when
 * its option does; without it the text is an ordinary message. `/export`, `/export-trajectory`,
 * `/loop` and `/allowlist` answer an owner in a
 * direct message and no one else. The capabilities are `loopzero-host/chat-commands`; this module only words the
 * replies.
 */
export function conversationCommands<Ctx extends { readonly event: MessageEvent }>(
  say: (ctx: Ctx, text: string) => Promise<void>,
  /** A reply that tells the person the command failed, then the error, so the runner sees it. */
  fail: (ctx: Ctx, text: string, error: unknown) => Promise<never>,
  options: ConversationCommandOptions,
): CommandDefinition<Ctx>[] {
  const mask = (text: string): string => maskSecrets(text, options.secrets ?? [])
  const owner = (event: MessageEvent): boolean => options.isOwner?.(event) === true
  const definitions: CommandDefinition<Ctx>[] = []
  const { conversation, loops, allowlist, fast } = options
  if (conversation !== undefined) {
    definitions.push(
      defineCommand<Ctx>({ name: 'fork', description: describe('fork'), arg: 'optional', run: async (_arg, ctx) => say(ctx, await answerFork(conversation, ctx.event)) }),
      defineCommand<Ctx>({
        name: 'btw',
        aliases: ['side'],
        description: describe('btw'),
        arg: 'optional',
        run: async (arg, ctx) => {
          if (arg.trim() === '') return say(ctx, BTW_USAGE_REPLY)
          let answer: string
          try {
            const messages = await readSettled(conversation, ctx.event)
            answer = await askSideQuestion({ messages, question: arg, answer: (prompt) => conversation.askAside(ctx.event, prompt) })
          } catch (error) {
            return fail(ctx, BTW_FAILED_REPLY, error)
          }
          return say(ctx, mask(answer))
        },
      }),
      defineCommand<Ctx>({
        name: 'export',
        description: describe('export'),
        arg: 'optional',
        run: async (arg, ctx) => say(ctx, owner(ctx.event) ? mask(await answerExport(conversation, ctx.event, arg, mask)) : OWNER_ONLY_REPLY),
      }),
      defineCommand<Ctx>({
        name: 'export-trajectory',
        aliases: ['trajectory'],
        description: describe('export-trajectory'),
        arg: 'optional',
        run: async (arg, ctx) => say(ctx, owner(ctx.event) ? mask(await answerTrajectory(conversation, ctx.event, arg, mask)) : OWNER_ONLY_REPLY),
      }),
    )
  }
  if (loops !== undefined) {
    definitions.push(
      defineCommand<Ctx>({
        name: 'loop',
        description: describe('loop'),
        arg: 'optional',
        run: async (arg, ctx) => say(ctx, owner(ctx.event) ? mask(await answerLoop(loops(), ctx.event, arg)) : OWNER_ONLY_REPLY),
      }),
    )
  }
  if (allowlist !== undefined) {
    definitions.push(
      defineCommand<Ctx>({
        name: 'allowlist',
        description: describe('allowlist'),
        arg: 'optional',
        run: async (arg, ctx) => say(ctx, owner(ctx.event) ? await answerAllowlist(allowlist, ctx.event, arg) : OWNER_ONLY_REPLY),
      }),
    )
  }
  if (fast !== undefined) {
    definitions.push(
      defineCommand<Ctx>({ name: 'fast', description: describe('fast'), arg: 'optional', run: async (arg, ctx) => say(ctx, answerFast(fast, ctx.event, arg)) }),
    )
  }
  return definitions
}
