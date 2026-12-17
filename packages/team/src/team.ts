import type { ZodType, z } from 'zod'

import { TeamError } from './errors.js'

/** One bot of the cast. */
export interface BotSpec<Handle extends string = string> {
  /** What comes after the @. Unique in the team. */
  readonly handle: Handle
  readonly name: string
  /** One line: what the bot is for. */
  readonly role: string
  readonly voice?: string
  readonly instructions: string
  /** Tool names the product resolves. */
  readonly tools?: readonly string[]
}

/** Who answers a gate. */
export type GatePolicy<Handle extends string = string, Outcome = unknown> =
  /** Waits for the owner. `via` is passed to `notifyOwner` as is, for example `['slack']`. */
  | { readonly by: 'owner'; readonly via?: readonly string[] }
  /** Decides at once with the outcome given here, without judging anything. */
  | { readonly by: 'auto'; readonly outcome: Outcome }
  /** The bot with this handle reads the question and the context and answers. */
  | { readonly by: 'bot'; readonly bot: Handle }

/** A point where work stops until someone, or something, decides. */
export interface GateSpec<Handle extends string = string, Schema extends ZodType = ZodType> {
  /** What the bot or the owner reads to decide. */
  readonly question: string
  /** The shape of a decision. Every outcome, from any policy, is checked against it. */
  readonly outcome: Schema
  /** The policy while the scope's autopilot is on. */
  readonly autopilot: GatePolicy<Handle, z.output<Schema>>
  /** The policy while the autopilot is off. Default: `{ by: 'owner' }`. */
  readonly manual?: GatePolicy<Handle, z.output<Schema>>
}

/** The outcome schema of each gate, by gate name. */
export type GateSchemas = Readonly<Record<string, ZodType>>

export interface TeamOptions<
  Handle extends string = string,
  Gates extends GateSchemas = GateSchemas,
> {
  readonly bots: readonly BotSpec<Handle>[]
  readonly gates?: { readonly [Gate in keyof Gates]: GateSpec<NoInfer<Handle>, Gates[Gate]> }
}

export interface Team<Handle extends string = string, Gates extends GateSchemas = GateSchemas> {
  readonly bots: readonly BotSpec<Handle>[]
  /** Throws a `TeamError` with code `unknown_bot` for a handle outside the cast. */
  bot(handle: string): BotSpec<Handle>
  /** Throws a `TeamError` with code `unknown_gate` for a gate the team does not declare. */
  gate<Gate extends keyof Gates & string>(name: Gate): GateSpec<Handle, Gates[Gate]>
  /** The gate's policy for the autopilot switch in this position. */
  policy<Gate extends keyof Gates & string>(
    gate: Gate,
    autopilot: boolean,
  ): GatePolicy<Handle, z.output<Gates[Gate]>>
}

const OWNER: GatePolicy<never, never> = { by: 'owner' }

/**
 * Declare the cast and its gates. Throws a `TeamError` for a handle used twice (`duplicate_bot`), a gate
 * decided by a bot outside the cast (`unknown_bot`) and an automatic outcome its gate's schema refuses
 * (`invalid_outcome`).
 */
export function defineTeam<const Handle extends string, const Gates extends GateSchemas>(
  options: TeamOptions<Handle, Gates>,
): Team<Handle, Gates> {
  const bots = new Map<string, BotSpec<Handle>>()
  for (const spec of options.bots) {
    if (bots.has(spec.handle)) {
      throw new TeamError('duplicate_bot', `Two bots in the team have the handle "${spec.handle}".`)
    }
    bots.set(spec.handle, spec)
  }
  const gates = new Map<string, GateSpec<Handle>>(Object.entries(options.gates ?? {}))

  const team: Team<Handle, Gates> = {
    bots: options.bots,
    bot(handle) {
      const spec = bots.get(handle)
      if (spec === undefined) {
        const cast = [...bots.keys()].map((one) => `"${one}"`).join(', ') || 'nobody'
        throw new TeamError('unknown_bot', `No bot "${handle}" in the team. The cast is: ${cast}.`)
      }
      return spec
    },
    gate(name) {
      const spec = gates.get(name)
      if (spec === undefined) {
        const known = [...gates.keys()].map((one) => `"${one}"`).join(', ') || 'none'
        throw new TeamError(
          'unknown_gate',
          `No gate "${name}" in the team. Its gates are: ${known}.`,
        )
      }
      return spec as never
    },
    policy(gate, autopilot) {
      const spec = team.gate(gate)
      return autopilot ? spec.autopilot : (spec.manual ?? OWNER)
    },
  }

  for (const [name, spec] of gates) {
    for (const policy of [spec.autopilot, spec.manual]) {
      if (policy !== undefined) checkPolicy(team, name, policy)
    }
  }
  return team
}

/** Throws when the policy names a bot outside the cast or an outcome the gate refuses. */
export function checkPolicy(team: Team, gate: string, policy: GatePolicy): void {
  if (policy.by === 'bot') team.bot(policy.bot)
  if (policy.by === 'auto') parseOutcome(team.gate(gate).outcome, policy.outcome, gate)
}

/** The outcome as the schema outputs it, or a `TeamError` with code `invalid_outcome`. */
export function parseOutcome(schema: ZodType, outcome: unknown, gate: string): unknown {
  const parsed = schema.safeParse(outcome)
  if (!parsed.success) {
    throw new TeamError(
      'invalid_outcome',
      `The outcome does not fit gate "${gate}": ${parsed.error.message}`,
      { cause: parsed.error },
    )
  }
  return parsed.data
}
