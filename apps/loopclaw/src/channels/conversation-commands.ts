import { type CommandDefinition, defineCommand } from 'loopzero-agents/commands'
import { maskSecrets } from 'loopzero-gateway'
import type { MessageEvent } from 'loopzero-gateway'
import {
  askSideQuestion,
  type ChatLoops,
  ConversationError,
  ConversationExportError,
  exportConversationHtml,
  type ForkedConversation,
  LOOP_USAGE,
  parseLoopCommand,
  RecurringPromptError,
  type RuntimeAllowlist,
  type SessionModelSwitch,
} from 'loopzero-host/chat-commands'
import type { SessionMessage } from 'loopzero-sdk'

import { OWNER_ONLY_REPLY } from './owner-commands.js'

/** The conversation of a message: what `/fork`, `/btw` and `/export` act on (`chatSessions`). */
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
}

/** `/allowlist`: the setting's fixed senders and the store an owner changes at runtime. */
export interface AllowlistAccess {
  /** The keys `LOOPCLAW_ALLOWLIST` admits, access groups resolved. */
  readonly fixed: readonly string[]
  /** Absent without `LOOPCLAW_STATE_DIR`: the list can be shown but not changed. */
  readonly runtime: RuntimeAllowlist | undefined
  /**
   * The sender key an owner's `platform:senderId` stands for, or why it cannot be allowed (an
   * unknown platform, an unauthenticated one). The access policy's own rule, passed in so this
   * module words replies and decides nothing about access.
   */
  readonly entryKey: (entry: string) => { readonly key: string } | { readonly refusal: string }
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
export const LOOPS_OFF_REPLY = 'The scheduler is not running, so no loop can start here.'
export const ALLOWLIST_USAGE_REPLY = 'Usage: /allowlist | /allowlist add <platform:senderId> | /allowlist remove <platform:senderId>'
export const ALLOWLIST_FIXED_REPLY = 'The allowlist cannot be changed here: set LOOPCLAW_STATE_DIR so it can be kept.'
export const FAST_UNSET_REPLY = 'No fast model is set; name one in LOOPCLAW_FAST_MODEL.'
export const FAST_USAGE_REPLY = 'Usage: /fast [on|off] (switch this chat to the fast model and back)'

/** The title of an exported conversation's page. */
const EXPORT_TITLE = 'Conversation with LoopClaw'
/** The start of an exported file's generated name. */
const EXPORT_FILE_PREFIX = 'loopclaw-conversation'
/** The workspace folders that hold the instance's own state, where no export may be written. */
const EXPORT_PROTECTED_DIRS = ['.loopclaw', '.loopzero'] as const

/** The commands of this module as `/help` lists them. */
export const CONVERSATION_COMMAND_DESCRIPTIONS = [
  { name: 'fork', usage: '/fork', description: 'continue in a copy of this conversation, leaving the original as it was' },
  { name: 'btw', usage: '/btw <question>, /side', description: 'ask a side question that does not join this conversation' },
  { name: 'export', usage: '/export [file.html]', description: 'save this conversation as an HTML file in the workspace (owner only)' },
  { name: 'loop', usage: '/loop <interval> <prompt> | status | stop [<id>|all]', description: 'run a prompt in this chat on an interval (owner only)' },
  { name: 'allowlist', usage: '/allowlist [add|remove <platform:senderId>]', description: 'the senders allowed to talk to me (owner only)' },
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
    const exported = await exportConversationHtml({
      workspace: conversation.workspace,
      messages,
      title: EXPORT_TITLE,
      filePrefix: EXPORT_FILE_PREFIX,
      protectedDirs: EXPORT_PROTECTED_DIRS,
      redact: mask,
      ...(path === '' ? {} : { path }),
    })
    return `Exported this conversation (${plural(exported.messages, 'message')}) to ${exported.relativePath} in the workspace.`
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
        : [`Loops in this chat (${String(running.length)}):`, ...running.map((loop) => `- ${loop.id}: every ${loop.interval}: ${loop.prompt}`)].join('\n')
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
  }
}

async function answerAllowlist(allowlist: AllowlistAccess, arg: string): Promise<string> {
  const [verb = '', ...rest] = arg.trim().split(/\s+/)
  const action = verb.toLowerCase()
  if (action === '' || action === 'list') {
    const lines = [
      ...allowlist.fixed.map((key) => `${key} (LOOPCLAW_ALLOWLIST)`),
      ...(allowlist.runtime?.list() ?? []).filter((key) => !allowlist.fixed.includes(key)),
    ]
    return lines.length === 0 ? 'No sender is allowed besides the owners and paired senders.' : [`Allowed senders (${String(lines.length)}):`, ...lines.map((line) => `- ${line}`)].join('\n')
  }
  if ((action !== 'add' && action !== 'remove') || rest.length !== 1) return ALLOWLIST_USAGE_REPLY
  if (allowlist.runtime === undefined) return ALLOWLIST_FIXED_REPLY
  const entry = allowlist.entryKey(rest[0]!)
  if ('refusal' in entry) return entry.refusal
  const { key } = entry
  if (action === 'add') {
    if (allowlist.fixed.includes(key)) return `${key} is already allowed by LOOPCLAW_ALLOWLIST.`
    return (await allowlist.runtime.add(key)) ? `Allowed ${key}.` : `${key} was already allowed.`
  }
  if (allowlist.fixed.includes(key)) return `${key} is allowed by LOOPCLAW_ALLOWLIST; change that setting to remove it.`
  return (await allowlist.runtime.remove(key)) ? `Removed ${key}.` : `${key} was not on the allowlist.`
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
 * `/fork`, `/btw` (`/side`), `/export`, `/loop`, `/allowlist` and `/fast`: answered by the
 * instance with no turn of the session's agent. Each exists only when its option does; without
 * it the text is an ordinary message. `/export`, `/loop` and `/allowlist` answer an owner in a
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
        run: async (arg, ctx) => say(ctx, owner(ctx.event) ? await answerAllowlist(allowlist, arg) : OWNER_ONLY_REPLY),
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
