import { LoopClawConfigError } from '../control-plane/errors.js'

const VARIABLE = 'LOOPCLAW_AGENT_WORKERS'

/** Where an agent's turns run when they do not run here: a paired worker, and optionally its model. */
export interface AgentWorkerPlacement {
  /** The worker's device name, as it paired (`loopclaw worker pair --name`). */
  readonly worker: string
  /** A model the worker serves; absent means the worker's own default. */
  readonly model?: string
}

function bad(detail: string): LoopClawConfigError {
  return new LoopClawConfigError(`${VARIABLE} ${detail}`, { variable: VARIABLE })
}

/**
 * `LOOPCLAW_AGENT_WORKERS=main=gpu-box,work=laptop@ollama/qwen2.5:0.5b` (OC-134): each listed
 * agent's chat turns run whole on that paired worker, with the worker's own model configuration;
 * after `@`, a model the worker serves. The agent id is `main` or a `LOOPCLAW_AGENTS` id. Unset or
 * blank: every agent runs here. Anything malformed refuses the start, naming the variable.
 */
export function readAgentWorkers(env: Readonly<Record<string, string | undefined>>): ReadonlyMap<string, AgentWorkerPlacement> {
  const placements = new Map<string, AgentWorkerPlacement>()
  const raw = env[VARIABLE]?.trim() ?? ''
  if (raw === '') return placements
  for (const entry of raw.split(',').map((part) => part.trim())) {
    const equals = entry.indexOf('=')
    const agent = entry.slice(0, Math.max(equals, 0)).trim()
    const target = entry.slice(equals + 1).trim()
    const at = target.indexOf('@')
    const worker = (at < 0 ? target : target.slice(0, at)).trim()
    const model = at < 0 ? undefined : target.slice(at + 1).trim()
    if (equals < 1 || !/^\w+$/.test(agent) || worker === '' || model === '') {
      throw bad('must be <agent>=<worker>[@<model>] pairs separated by commas')
    }
    if (placements.has(agent)) throw bad(`places agent ${agent} twice`)
    placements.set(agent, model === undefined ? { worker } : { worker, model })
  }
  return placements
}
