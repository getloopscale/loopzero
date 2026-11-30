import { parseChatCommand } from 'loopzero-gateway'
import type { ChatCommand, GatewayHook, HookDecision, MessageEvent } from 'loopzero-gateway'
import { shouldRespondInChat } from 'loopzero-gateway-telegram'
import type { Context } from 'grammy'

import { MENTION_AWARE } from './adapter-factory.js'

export type GroupActivationMode = 'mention' | 'always'

export interface GroupActivationOptions {
  /** The policy's owner rule, built in composition: only an owner may change a group's mode. */
  readonly isOwner: (platform: string, senderId: string) => boolean
  /** `LOOPCLAW_GROUP_ACTIVATION`, the mode of every group until an owner changes it. */
  readonly mode: GroupActivationMode
  /** Where a context the hook cannot read is reported. Default: standard error. */
  readonly write?: (line: string) => void
}

const HOOK_NAME = 'loopclaw-group-activation'
/** What `/help` says about the command this hook answers. */
export const ACTIVATION_DESCRIPTION: Pick<ChatCommand, 'name' | 'usage' | 'description'> = {
  name: 'activation',
  usage: '/activation mention|always',
  description: 'how a group activates the bot (groups only)',
}
/**
 * The command, behind an optional leading mention (Slack keeps `<@U…>` in the text, Mattermost and
 * WhatsApp `@name`) and with Telegram's optional `@botname` suffix; the argument is checked apart.
 */
const USAGE = 'Use /activation mention or /activation always.'

/** The grammy context the Telegram adapter carries, with the bot identity grammy sets from `getMe`. */
type TelegramContext = Context & { readonly me: { readonly username: string; readonly id: number } }

function isTelegramContext(raw: unknown): raw is TelegramContext {
  if (typeof raw !== 'object' || raw === null) return false
  const me = (raw as { me?: { username?: unknown; id?: unknown } }).me
  return typeof (raw as { chat?: unknown }).chat === 'object' && typeof me?.username === 'string' && typeof me.id === 'number'
}

function isMode(value: string | undefined): value is GroupActivationMode {
  return value === 'mention' || value === 'always'
}

/**
 * Group activation (FR-007, OC-20), decided here per group. A Telegram message is read with
 * `shouldRespondInChat`; on the platforms of `MENTION_AWARE` the adapter marks each group message
 * `addressed` and under `mention` only a message marked `true` goes on. Any other platform's
 * adapter cannot tell, so its group messages go on as they always did. Runs after the owner policy
 * hook, so only owners and paired senders reach it, and an owner's `/activation mention|always`
 * changes that group's mode for the life of the process.
 */
export function createGroupActivationHook(options: GroupActivationOptions): GatewayHook {
  const write = options.write ?? ((line: string) => void process.stderr.write(`${line}\n`))
  const modes = new Map<string, GroupActivationMode>()
  let reportedUnreadable = false
  const reportedUnmarked = new Set<string>()
  // A Slack channel and a Discord channel may share an id; a mode belongs to one of them.
  const keyOf = (event: MessageEvent): string => (event.platform === 'telegram' ? event.channel.id : `${event.platform}:${event.channel.id}`)
  const decides = (platform: string): boolean => platform === 'telegram' || MENTION_AWARE.has(platform)

  const activation = (event: MessageEvent, argument: string | undefined): HookDecision => {
    if (!decides(event.platform)) {
      return { block: true, message: `Group activation cannot be changed on ${event.platform}: its adapter does not say whether a message mentions the bot.` }
    }
    const mode = argument?.trim()
    if (!isMode(mode)) return { block: true, message: USAGE }
    modes.set(keyOf(event), mode)
    return { block: true, message: `Group activation is now ${mode}.` }
  }

  /** Whether a group message of a `MENTION_AWARE` platform mentions the bot; one the adapter left unmarked does not. */
  const marked = (event: MessageEvent): boolean => {
    if (event.addressed === undefined && !reportedUnmarked.has(event.platform)) {
      reportedUnmarked.add(event.platform)
      write(`${HOOK_NAME}: a ${event.platform} group message did not say whether it mentions the bot; treated as unmentioned`)
    }
    return event.addressed === true
  }

  /** Whether a Telegram group message is addressed to the bot; an unreadable context is not. */
  const addressed = (event: MessageEvent): boolean => {
    const raw = event.platform === 'telegram' ? event.telegram.raw : undefined
    if (!isTelegramContext(raw)) {
      if (!reportedUnreadable) write(`${HOOK_NAME}: a telegram group message carried no bot identity; treated as unmentioned`)
      reportedUnreadable = true
      return false
    }
    return shouldRespondInChat(raw, { botUsername: raw.me.username, botId: raw.me.id })
  }

  return {
    name: HOOK_NAME,
    pre_inbound({ event }) {
      if (event.channel.type === 'dm') return undefined
      const command = parseChatCommand(event.text)
      if (command?.name === 'activation') {
        // Only an owner changes a mode; anyone else's command never becomes a prompt either.
        return options.isOwner(event.platform, event.sender.id) ? activation(event, command.arg) : { block: true }
      }
      if (!decides(event.platform)) return undefined
      const mode = modes.get(keyOf(event)) ?? options.mode
      if (mode === 'always') return undefined
      return (event.platform === 'telegram' ? addressed(event) : marked(event)) ? undefined : { block: true }
    },
  }
}
