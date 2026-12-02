import {
  createCommandRegistry,
  defineCommand,
  turnCommandHandlers,
  type CommandDefinition,
  type TurnControl,
} from 'loopzero-agents/commands'

import { CHAT_COMMANDS, infoReply } from '../channels/info-commands.js'
import { NEW_CONVERSATION_REPLY } from '../channels/reply-handler.js'
import type { TurnRunner } from '../control-plane/turn.js'

/** What WebChat's own commands act on, for one chat. Absent members make that command an ordinary message. */
export interface LocalCommandContext {
  readonly model: string | undefined
  /**
   * The chat's turns: `/stop`, `/steer` and `/think` act on the turns and the thinking level of
   * session `key` (the sessions' control, which channels share); `/think` exists when the control
   * has levels.
   */
  readonly turns: { readonly control: TurnControl; readonly key: string }
  /** `/compact`: the one-line result. */
  readonly compact?: () => Promise<string>
  /** `/new` and `/reset`: starts the chat's session afresh, after its running turns are stopped. */
  readonly reset?: () => Promise<void>
}

/** What `/new` answers once the chat's conversation was started afresh: the reply every chat surface sends. */
export { NEW_CONVERSATION_REPLY }

/** The commands WebChat answers: the ones every chat surface shares, then the two it defines itself. */
const WEBCHAT_COMMANDS = [
  ...CHAT_COMMANDS,
  defineCommand({ name: 'new', description: 'start a new conversation', arg: 'none', aliases: ['reset'] }),
  defineCommand({ name: 'help', description: 'this list', arg: 'none', aliases: ['commands'] }),
]

/** What one local command writes its reply to: the message it answers and, once run, the reply. */
interface Exchange {
  readonly message: string
  reply?: string
}

/**
 * WebChat's commands in one registry, the definitions of `WEBCHAT_COMMANDS` with a handler each. A
 * command whose member is absent is left out, so it is an ordinary message; `/model <id>` answers
 * with the refusal of `infoReply`, it never switches the model.
 */
function localCommands(context: LocalCommandContext) {
  const { control, key } = context.turns
  const info = (_arg: string, x: Exchange): void => {
    x.reply = infoReply(x.message, context.model, 'webchat', [
      `Thinking: ${control.effort(key) ?? 'default'}`,
      `Running turns: ${String(control.running(key))}`,
    ])
  }
  const { compact, reset } = context
  const turnHandlers = turnCommandHandlers<Exchange>(control, {
    keyOf: () => key,
    say: (x, text) => void (x.reply = text),
    ...(reset === undefined ? {} : { resetSession: reset }),
  })
  const { setEffort, stop, steer, reset: resetTurns } = turnHandlers
  /** One line per command this chat answers, with the other names it goes by. */
  const helpLines = (): string[] =>
    WEBCHAT_COMMANDS.filter((definition) => handlers[definition.name]?.present === true).map(
      (definition) => `${[definition.name, ...(definition.aliases ?? [])].map((name) => `/${name}`).join(', ')} - ${definition.description}`,
    )
  const handlers: Readonly<
    Record<
      string,
      {
        readonly present: boolean
        readonly run: (arg: string, x: Exchange) => void | Promise<void>
      }
    >
  > = {
    status: { present: true, run: info },
    model: { present: true, run: info },
    think: { present: setEffort !== undefined, run: async (arg, x) => setEffort?.(arg, x) },
    compact: {
      present: compact !== undefined,
      run: async (_arg, x) => void (x.reply = await compact?.()),
    },
    stop: { present: stop !== undefined, run: async (_arg, x) => stop?.(x) },
    steer: { present: steer !== undefined, run: async (arg, x) => steer?.(arg, x) },
    // A turn still running belongs to the conversation that ends here, so `/new` stops it first.
    new: { present: resetTurns !== undefined, run: async (_arg, x) => resetTurns?.(x) },
    help: {
      present: true,
      run: (_arg, x) => void (x.reply = ['Commands answered without the model:', ...helpLines()].join('\n')),
    },
  }
  return createCommandRegistry<Exchange>(
    WEBCHAT_COMMANDS.flatMap((definition) => {
      const handler = handlers[definition.name]
      return handler?.present === true
        ? [{ ...definition, run: handler.run } as CommandDefinition<Exchange>]
        : []
    }),
  )
}

/**
 * A runner that answers WebChat's slash commands itself (OC-105): no model turn, and no usage in
 * the outcome, so no usage line. Any other text goes to `runner`.
 */
export function withLocalCommands(runner: TurnRunner, context: LocalCommandContext): TurnRunner {
  const registry = localCommands(context)
  return async (message, emit, signal) => {
    const exchange: Exchange = { message }
    // A Telegram `/model@bot` names the same command.
    await registry.dispatch(message.trim().replace(/^(\/\w+)@\S+/, '$1'), exchange)
    const reply = exchange.reply
    if (reply === undefined) return runner(message, emit, signal)
    emit({ type: 'text_delta', content: reply })
    emit({
      type: 'done',
      result: reply,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 0,
    })
    return { ok: true }
  }
}
