import { type StreamEvent, turnEventStream } from 'loopzero-agents/bridge'

import type { TurnRunner } from '../control-plane/turn.js'
import { formatUsageLine } from '../usage/turn-usage.js'

/**
 * The `createRun` `generateAgentRoutes` calls: the chat's turn runner (`turnFor`, one session agent
 * per chat id) as the framework's `turnEventStream`, whose `done` carries the turn's usage and whose
 * failed turn ends with one error (FR-006). Each run's turn is cancelled when `signal` aborts; a
 * finished turn's usage line goes to `write`.
 */
export function createWebchatRun(
  turnFor: (chatId: string) => TurnRunner,
  signal: AbortSignal,
  write: (line: string) => void = () => undefined,
): (message: string, sessionId: string) => AsyncIterable<StreamEvent> {
  return (message, chatId) =>
    turnEventStream(turnFor(chatId), message, {
      signal,
      onUsage: (usage) => write(formatUsageLine('webchat', usage)),
    })
}
