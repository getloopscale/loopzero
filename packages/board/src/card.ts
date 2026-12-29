/**
 * - `waiting`: for a person, or for `engine.start`.
 * - `queued` and `running`: the phase's agent has it.
 * - `done`: the agent reached the goal and the phase does not say where the card goes next.
 * - `stopped`: the agent ended without reaching it. `result` says how.
 */
export type CardState = 'waiting' | 'queued' | 'running' | 'done' | 'stopped'

export interface CardMove {
  /** The `requestId` of the move. A second request with it does nothing. */
  readonly requestId: string
  readonly from: string
  readonly to: string
  /** Who asked. Absent when the card moved by itself. */
  readonly by?: string
  /** Milliseconds since the epoch. */
  readonly at: number
}

export interface CardResult {
  readonly phase: string
  readonly status: 'completed' | 'failed' | 'blocked' | 'budget_limited'
  /** The judge's reason, or what went wrong. */
  readonly reason: string
  /** The agent's last answer. */
  readonly response?: string
}

/** What the app keeps with a card, such as who works on it. Plain JSON, which the board never reads. */
export type CardDetails = Readonly<Record<string, unknown>>

export interface Card {
  readonly id: string
  /** What the card stands for outside the board, such as an issue. One card has it. */
  readonly key?: string
  readonly title: string
  readonly body?: string
  readonly url?: string
  readonly details?: CardDetails
  readonly phase: string
  readonly state: CardState
  /** Goes up each time the card enters a phase or is started, so that older work cannot change it. */
  readonly attempt: number
  /** Goes up with every change. */
  readonly revision: number
  readonly moves: readonly CardMove[]
  /** One for each time an agent ended, the last one last. */
  readonly results: readonly CardResult[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewCard {
  /** A second card with the same key is the first one. */
  readonly key?: string
  readonly title: string
  readonly body?: string
  readonly url?: string
  readonly details?: CardDetails
}
