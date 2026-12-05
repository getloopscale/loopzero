import type { ModelSelection, ServiceTier } from 'loopzero-sdk'

/** The part of an SDK agent the switch reads: the model its sends run on now. */
export interface SwitchableAgent {
  readonly model?: ModelSelection | string
}

/** What a session switches to: a second model, a service tier on the model it has, or both. */
export interface SessionModelSwitchTarget {
  /** The second model, as `<provider>/<model>`. Absent: the session keeps its own model. */
  readonly model?: string
  /**
   * The service tier the session's requests ask for while the switch is on (`ModelSelection.serviceTier`
   * of the SDK): `"priority"` is the provider's fast tier. Absent: no tier is sent.
   */
  readonly serviceTier?: ServiceTier
}

/**
 * A second model, a service tier, or both, that a session can switch to and back (`/fast`), kept per
 * session key for the life of the process. The app passes `modelFor(key, agent)` as the per-send
 * `model` of each of the session's turns (`SendOptions.model` of the SDK), so the session's agent,
 * its history and its other options stay as they are.
 *
 * The SDK keeps a per-send model: the agent goes on running on it after that send. So switching back
 * is not a matter of sending no model. The switch records the agent's own selection the first time
 * it moves the agent off it, and hands that selection back once the session turns the switch off.
 */
export interface SessionModelSwitch {
  /** The model a session switches to; absent when the switch only asks for a tier. */
  readonly model?: string
  /** The tier a session asks for while the switch is on; absent when the switch only changes the model. */
  readonly serviceTier?: ServiceTier
  isOn(key: string): boolean
  turnOn(key: string): void
  turnOff(key: string): void
  /**
   * The `model` for the next send of `agent`, the agent of session `key`. While the session has the
   * switch on: the second model (or the agent's own), keeping the agent's own `url` and `params`
   * (a thinking level rides there), with the tier when the switch has one. Once it is off and the
   * agent still runs on what the switch gave it, the selection the agent had before. Otherwise
   * `undefined`: the agent is on its own model and the send names none.
   */
  modelFor(key: string, agent: SwitchableAgent): ModelSelection | undefined
}

const selectionOf = (model: ModelSelection | string | undefined): ModelSelection | undefined =>
  typeof model === 'string' ? { id: model } : model

/**
 * A switch to `target`: a model id (the form this took before tiers), or a second model and a tier.
 * A switch that names neither, or a blank model, is a `TypeError`, since it would do nothing.
 */
export function createSessionModelSwitch(
  target: string | SessionModelSwitchTarget,
): SessionModelSwitch {
  const wanted = typeof target === 'string' ? { model: target } : target
  const name = wanted.model?.trim()
  if (name === '') throw new TypeError('createSessionModelSwitch: the model to switch to is blank')
  const tier = wanted.serviceTier
  if (name === undefined && tier === undefined) {
    throw new TypeError('createSessionModelSwitch: name a model, a service tier or both')
  }
  const on = new Set<string>()
  // The agent's own selection, recorded before the switch first moved it; per agent object, so an
  // agent built anew (after /new, or with another thinking level) starts from its own model again.
  const own = new WeakMap<SwitchableAgent, ModelSelection | undefined>()
  /** Whether `current` is what the switch gave the agent, so turning off has to hand the own one back. */
  const isSwitched = (current: ModelSelection | undefined): boolean =>
    current !== undefined &&
    (name === undefined || current.id === name) &&
    (tier === undefined || current.serviceTier === tier)
  return {
    ...(name === undefined ? {} : { model: name }),
    ...(tier === undefined ? {} : { serviceTier: tier }),
    isOn: (key) => on.has(key),
    turnOn: (key) => {
      on.add(key)
    },
    turnOff: (key) => {
      on.delete(key)
    },
    modelFor: (key, agent) => {
      const current = selectionOf(agent.model)
      if (on.has(key)) {
        if (!own.has(agent)) own.set(agent, current)
        const base = own.get(agent)
        const id = name ?? base?.id
        // A tier alone needs the agent's own model to ride on; an agent with none is left as it is.
        if (id === undefined) return undefined
        return {
          id,
          ...(base?.url === undefined ? {} : { url: base.url }),
          ...(base?.params === undefined ? {} : { params: base.params }),
          ...(tier === undefined ? {} : { serviceTier: tier }),
        }
      }
      if (!own.has(agent) || !isSwitched(current)) return undefined
      return own.get(agent)
    },
  }
}
