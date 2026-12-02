import { parseChatCommand } from 'loopzero-gateway'
import type { GatewayHook, HookDecision, MessageEvent } from 'loopzero-gateway'

import { ReplyOutputError } from './errors.js'

/** How {@link createConversationModeHook} is built. */
export interface ConversationModeHookOptions<M extends string> {
  /** The gateway hook's name. */
  readonly name: string
  /** The command, without its slash: `usage` answers `/usage <mode>`. */
  readonly command: string
  /** Every mode the command takes. */
  readonly modes: readonly M[]
  /** The mode of a conversation that never set one; setting it forgets the conversation's entry. */
  readonly defaultMode: M
  /** The conversation a message belongs to, usually the session key the router derives. */
  readonly keyOf: (event: MessageEvent) => string
  /** The answer to a bare command or an argument that is no mode. */
  readonly usageReply: string
  /** The answer once a conversation's mode is set. */
  readonly changedReply: (mode: M) => string
}

/** A per-conversation mode, set by one chat command and read when a reply is built. */
export interface ConversationModeHook<M extends string> {
  /** Answers `/<command> <mode>` itself: the command never reaches the agent. */
  readonly hook: GatewayHook
  /** The mode of the event's conversation now; read it when the reply is sent, not when the turn starts. */
  modeFor(event: MessageEvent): M
}

/**
 * A chat command that sets a mode per conversation, such as `/usage off|tokens|cost|full` for a
 * reply's usage footer. Put the hook after the access policy, so only senders who may talk to the
 * agent reach it. A message of more than one line is never the command and stays an ordinary
 * message. Modes are held in memory for the life of the process.
 *
 * @throws {@link ReplyOutputError} `invalid_conversation_mode` when `command` is empty or
 *   `defaultMode` is not one of `modes`.
 */
export function createConversationModeHook<M extends string>(
  options: ConversationModeHookOptions<M>,
): ConversationModeHook<M> {
  const { command, defaultMode, keyOf } = options
  if (command.trim() === '') {
    throw new ReplyOutputError('invalid_conversation_mode', `${options.name}: the command is empty`)
  }
  const modes: ReadonlySet<string> = new Set(options.modes)
  if (!modes.has(defaultMode)) {
    throw new ReplyOutputError(
      'invalid_conversation_mode',
      `${options.name}: the default mode "${defaultMode}" is not one of the modes of /${command}`,
    )
  }
  const isMode = (value: string): value is M => modes.has(value)
  const chosen = new Map<string, M>()
  const answer = (event: MessageEvent, argument: string): HookDecision => {
    const mode = argument.trim()
    if (!isMode(mode)) return { block: true, message: options.usageReply }
    if (mode === defaultMode) chosen.delete(keyOf(event))
    else chosen.set(keyOf(event), mode)
    return { block: true, message: options.changedReply(mode) }
  }
  return {
    hook: {
      name: options.name,
      pre_inbound({ event }) {
        const parsed = parseChatCommand(event.text)
        return parsed?.name === command && !/[\r\n]/.test(parsed.arg)
          ? answer(event, parsed.arg)
          : undefined
      },
    },
    modeFor: (event) => chosen.get(keyOf(event)) ?? defaultMode,
  }
}
