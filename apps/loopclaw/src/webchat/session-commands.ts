import { type CompactSettings, runCompact } from '../channels/compact-command.js'
import type { TurnRunner } from '../control-plane/turn.js'
import type { ChatBoundary, ChatTurns } from '../sessions/chat-sessions.js'
import { webchatEvent } from './chat-id.js'
import { currentComposer } from './composer.js'
import { withLocalCommands } from './local-commands.js'

export interface WebchatCommandOptions {
  readonly model: string
  /** The chat's model turn: a runner over its session agent. */
  readonly runnerFor: (chatId: string) => TurnRunner
  readonly withChatAgent: ChatBoundary
  /** The sessions' turn control (`ChatSessions.turns`), the one the channels use too. */
  readonly turns: ChatTurns
  readonly compact: CompactSettings
  /** Starts the chat's session afresh (`ChatSessionPool.reset`); without it, `/new` is an ordinary message. */
  readonly reset?: (event: ReturnType<typeof webchatEvent>) => Promise<void>
}

/**
 * The WebChat turn runner of each chat id with `/status`, `/model`, `/think`, `/compact`, `/stop`,
 * `/steer`, `/new` and `/help` answered without a model turn (OC-105). Every model turn is tracked
 * in the sessions' turn control under the chat's session key, so `/stop` and `/steer` reach it.
 */
export function webchatTurnFor(options: WebchatCommandOptions): (chatId: string) => TurnRunner {
  const { control, keyOf } = options.turns
  return (chatId) => {
    const event = webchatEvent(chatId)
    const key = keyOf(event)
    const base = options.runnerFor(chatId)
    // `/steer` reaches the session's agent through a lease of its own, as the turn holds another.
    const steer = (note: string): Promise<unknown> =>
      options.withChatAgent(event, async (lease) => {
        try {
          return await lease.agent.send(note, { queueMode: 'steer' })
        } finally {
          lease.release()
        }
      })
    // Every model turn can be stopped by `/stop`, as well as by its own request leaving.
    const tracked: TurnRunner = async (message, emit, signal) => {
      const own = new AbortController()
      const stopOwn = (): void => own.abort()
      if (signal?.aborted === true) stopOwn()
      else signal?.addEventListener('abort', stopOwn, { once: true })
      // An effort picked in the composer is the chat's `/think` level from this turn on (#56).
      const { effort } = currentComposer()
      if (effort !== undefined && control.effort(key) !== effort) control.setEffort(key, effort)
      const turn = control.begin(key, { cancel: stopOwn, steer })
      try {
        return await base(message, emit, own.signal)
      } finally {
        signal?.removeEventListener('abort', stopOwn)
        turn.end()
      }
    }
    const { reset } = options
    return withLocalCommands(tracked, {
      model: options.model,
      turns: { control, key },
      compact: () =>
        options.withChatAgent(event, (lease) =>
          runCompact(options.compact, lease.agentId).finally(() => lease.release()),
        ),
      ...(reset === undefined ? {} : { reset: () => reset(event) }),
    })
  }
}
