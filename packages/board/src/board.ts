import type { GoalLoopAgent, GoalOptions, GoalResult } from 'loopzero-agents'

import type { Card } from './card.js'

/** How a phase's work ended: the judge's verdict on the goal, or a limit that was reached. */
export type Outcome = Exclude<GoalResult['status'], 'paused'>

/** What an agent is made for: one card in one phase. */
export interface PhaseWork<Tool = unknown> {
  readonly card: Card
  readonly instructions: string
  readonly tools: readonly Tool[]
  /**
   * The conversation of this work. The same when the work is picked up again after a restart, and another
   * one each time a card enters the phase.
   */
  readonly sessionId: string
  readonly signal?: AbortSignal
}

export type PhaseOptions = Omit<GoalOptions, 'signal'>

export interface PhaseRunner<Tool = unknown> {
  /** Make the agent, with the instructions and the tools of the phase. An SDK `Agent` is one. */
  readonly agent: (work: PhaseWork<Tool>) => GoalLoopAgent | Promise<GoalLoopAgent>
  readonly instructions: string
  /** What has to be true for the work to be done. A judge model compares each answer with it. */
  readonly goal: string
  /** Turns, tokens and the judge's model. A function is asked each time the work starts. */
  readonly options?:
    | PhaseOptions
    | ((work: PhaseWork<Tool>) => PhaseOptions | Promise<PhaseOptions>)
}

export interface Phase<Key extends string = string, Tool = unknown> {
  readonly key: Key
  /** Absent, with no `handler` either, for a phase where people work. */
  readonly runner?: PhaseRunner<Tool>
  /**
   * Work done by code instead of a runner, such as telling somebody. A string it returns becomes the
   * result's `response`, and an error it throws ends the work as `failed`. A restart can call it again for the same
   * work, with the same `sessionId`, so whatever must happen once is keyed by that.
   */
  readonly handler?: (work: Omit<PhaseWork<Tool>, 'instructions'>) => unknown
  /** What the agent of this phase can use, and no other phase's. */
  readonly tools?: readonly Tool[]
  /** Where a card can go from here. Absent: nowhere. */
  readonly nextPhases?: readonly Key[]
  /** Where the card goes by itself when the work ends this way. Absent: it stays for a person. */
  readonly outcomes?: Readonly<Partial<Record<Outcome, Key>>>
  /** Start the agent or the handler when a card enters. Otherwise `engine.start(cardId)` does. */
  readonly autoStart?: boolean
}

export interface BoardOptions<Key extends string = string, Tool = unknown> {
  readonly phases: readonly Phase<Key, Tool>[]
  /**
   * How many times in a row a card may move by itself. Phases that send a card back to each other stop
   * here, until a person moves it. Default 10.
   */
  readonly maxAutomaticMoves?: number
}

export interface Board<Key extends string = string> {
  readonly phases: readonly Phase<Key>[]
  readonly maxAutomaticMoves: number
  /** Throws a `TypeError` for a key the board does not have. */
  phase(key: string): Phase<Key>
}

/** The phases cards go through. Throws when a phase names one that does not exist. */
export function defineBoard<const Key extends string, Tool = unknown>({
  phases,
  maxAutomaticMoves = 10,
}: BoardOptions<Key, Tool>): Board<Key> {
  const byKey = new Map<string, Phase<Key>>()
  for (const phase of phases as readonly Phase<Key>[]) {
    if (byKey.has(phase.key)) throw new TypeError(`The board has two phases "${phase.key}"`)
    byKey.set(phase.key, phase)
  }
  const phaseOf = (key: string): Phase<Key> => {
    const phase = byKey.get(key)
    if (phase === undefined) throw new TypeError(`The board has no phase "${key}"`)
    return phase
  }
  for (const {
    key,
    nextPhases = [],
    outcomes = {},
    autoStart,
    runner,
    handler,
  } of byKey.values()) {
    nextPhases.forEach(phaseOf)
    for (const [outcome, next] of Object.entries<Key>(outcomes as Record<string, Key>)) {
      if (!nextPhases.includes(next)) {
        throw new TypeError(
          `Phase "${key}" sends a ${outcome} card to "${next}", which is not in its nextPhases`,
        )
      }
    }
    if (runner && handler) throw new TypeError(`Phase "${key}" has a runner and a handler`)
    if (autoStart && !runner && !handler) {
      throw new TypeError(`Phase "${key}" has autoStart and no runner or handler`)
    }
  }
  return { phases: [...byKey.values()], maxAutomaticMoves, phase: phaseOf }
}
