import type { BasePlatformAdapter } from 'loopzero-gateway'

/** Where an event run's answer goes; an `undefined` adapter means its platform has not started. */
export interface EventDelivery {
  readonly adapter: BasePlatformAdapter | undefined
  readonly channelId: string
}

/**
 * What `event-bridge` asks of an event runner when it builds one: the subset of
 * `EventRunOptions` from `loopzero-gateway-agent` it sets. `L` is the agent lease the runner takes.
 */
export interface EventRunSpec<L> {
  readonly name: string
  readonly frameTag: string
  readonly instructions: string
  agent(): Promise<L>
  deliverTo(): EventDelivery
  readonly announce?: (attributes: Record<string, string> | undefined) => string | undefined
  readonly formatReply: (answer: string, attributes: Record<string, string> | undefined) => string
  readonly secrets: readonly string[]
  readonly write: (line: string) => void
}

/**
 * One event runner: frames the body as untrusted, runs one turn on a fresh agent and delivers the
 * answer. `createEventRun` from `loopzero-gateway-agent` returns one.
 */
export interface EventRunner {
  run(body: string, attributes?: Record<string, string>): Promise<void>
  idle(): Promise<void>
}

/**
 * Builds an event runner. Pass `createEventRun` from `loopzero-gateway-agent`; the type checks
 * that it accepts what `event-bridge` gives it, so a change to that package's options fails `tsc`.
 */
export type CreateEventRun<L> = (spec: EventRunSpec<L>) => EventRunner

/** Joins an app's own instructions (first, when given) and a framing paragraph. */
export function joinInstructions(own: string | undefined, framing: string): string {
  return own === undefined ? framing : `${own}\n\n${framing}`
}
