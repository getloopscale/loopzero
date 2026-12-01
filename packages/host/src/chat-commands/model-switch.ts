import type { ModelSelection } from 'loopzero-sdk'

/** The part of an SDK agent the switch reads: the model its sends run on now. */
export interface SwitchableAgent {
  readonly model?: ModelSelection | string
}

/**
 * A second model a session can switch to and back (`/fast`), kept per session key for the life of
 * the process. The app passes `modelFor(key, agent)` as the per-send `model` of each of the
 * session's turns (`SendOptions.model` of the SDK), so the session's agent, its history and its
 * other options stay as they are.
 *
 * The SDK keeps a per-send model: the agent goes on running on it after that send. So switching back
 * is not a matter of sending no model. The switch records the agent's own selection the first time
 * it moves the agent off it, and hands that selection back once the session turns the switch off.
 */
export interface SessionModelSwitch {
  /** The model a session switches to. */
  readonly model: string
  isOn(key: string): boolean
  turnOn(key: string): void
  turnOff(key: string): void
  /**
   * The `model` for the next send of `agent`, the agent of session `key`. While the session has the
   * switch on, the second model, keeping the agent's own `url` and `params` (a thinking level
   * rides there). Once it is off and the agent still runs on the second model, the selection the
   * agent had before. Otherwise `undefined`: the agent is on its own model and the send names none.
   */
  modelFor(key: string, agent: SwitchableAgent): ModelSelection | undefined
}

const selectionOf = (model: ModelSelection | string | undefined): ModelSelection | undefined =>
  typeof model === 'string' ? { id: model } : model

/** A switch to `model`; a blank model is a `TypeError`, since a switch to nothing would do nothing. */
export function createSessionModelSwitch(model: string): SessionModelSwitch {
  const name = model.trim()
  if (name === '') throw new TypeError('createSessionModelSwitch: the model to switch to is blank')
  const on = new Set<string>()
  // The agent's own selection, recorded before the switch first moved it; per agent object, so an
  // agent built anew (after /new, or with another thinking level) starts from its own model again.
  const own = new WeakMap<SwitchableAgent, ModelSelection | undefined>()
  return {
    model: name,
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
        return {
          id: name,
          ...(base?.url === undefined ? {} : { url: base.url }),
          ...(base?.params === undefined ? {} : { params: base.params }),
        }
      }
      if (!own.has(agent) || current?.id !== name) return undefined
      return own.get(agent)
    },
  }
}
