import type { ModelSelection } from 'loopzero-sdk'
import { withThinkingParam, type ThinkingLevel } from 'loopzero-agents/presets'

import type { SessionAgent } from './session-agents.js'

/**
 * The sessions (agent ids) that ran with a level at some point in this process. The SDK keeps a
 * per-send model for the sends after it, and an agent created with a level keeps it in the
 * registry it reopens from, so such a session names its model on every send from then on.
 */
const leveled = new Set<string>()

const isOn = (thinking: ThinkingLevel | undefined): thinking is ThinkingLevel =>
  thinking !== undefined && thinking !== 'off'

const selectionOf = (model: string | ModelSelection | undefined): ModelSelection | undefined =>
  typeof model === 'string' ? { id: model } : model

/** `selection` without the `thinking` param, the SDK's reasoning effort; its other params kept. */
function withoutThinking(selection: ModelSelection): ModelSelection {
  const params = (selection.params ?? []).filter((param) => param.id !== 'thinking')
  const { params: _dropped, ...rest } = selection
  return params.length === 0 ? rest : { ...rest, params }
}

/**
 * The session's agent with its thinking level, read when each message is sent, named on that send
 * (getloopscale/loopzero#56).
 *
 * The SDK reopens a saved session on the model it saved and drops the caller's (`Agent.resume`
 * keeps the persisted model, without its params), so a level set by `LOOPCLAW_THINKING`, `/think`
 * or the WebChat composer's effort never reached a chat that already existed. A per-send `model`
 * is honoured on a reopened session too, so the level rides there, on the model the send already
 * names (the composer's pick, `/fast`) or else on the one the agent runs on (its `url` included),
 * the configured `model` when the agent names none. With no level, or `off`, a
 * send is left as it is, unless the session had a level before: then it names the model without
 * one, since the SDK would keep the earlier one. A `steer` or other queued note joins a
 * running turn and is left as it is.
 */
export function withThinkingOnSend(
  agent: SessionAgent,
  agentId: string,
  model: string | ModelSelection | undefined,
  levelOf: () => ThinkingLevel | undefined,
): SessionAgent {
  if (model === undefined) return agent
  // An agent opened with a level carries it in the registry it reopens from.
  if (isOn(levelOf())) leveled.add(agentId)
  return new Proxy(agent, {
    get(target, key) {
      if (key === 'send') {
        const sender = target as unknown as { send(message: unknown, options?: object): unknown }
        return (message: unknown, options?: { model?: string | ModelSelection; queueMode?: unknown }): unknown => {
          if (options?.queueMode !== undefined) return sender.send(message, options)
          const thinking = levelOf()
          const base = selectionOf(options?.model) ?? selectionOf((target as { model?: string | ModelSelection }).model) ?? selectionOf(model)!
          if (isOn(thinking)) {
            leveled.add(agentId)
            return sender.send(message, { ...options, model: withThinkingParam(withoutThinking(base), thinking) })
          }
          if (!leveled.has(agentId)) return sender.send(message, options)
          return sender.send(message, { ...options, model: withoutThinking(base) })
        }
      }
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}
