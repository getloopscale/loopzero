import { createWorkerHub, createWorkerTurnAgent, type WorkerHub } from 'loopzero-agents/control'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { type AgentWorkerPlacement, readAgentWorkers } from '../routing/agent-workers.js'
import { clawRouting } from '../routing/claws.js'
import { MAIN_AGENT } from '../routing/routing-env.js'
import type { SessionAgent } from './session-agents.js'

/** What a chat session needs of the worker hub: sending a turn. */
export type WorkerDispatch = Pick<WorkerHub, 'dispatch'>

/** The ids an agent can have: the main agent, the `LOOPCLAW_AGENTS` ids and the installed claws. */
function knownAgents(env: Readonly<Record<string, string | undefined>>): Set<string> {
  const ids = (env.LOOPCLAW_AGENTS ?? '')
    .split(',')
    .map((entry) => entry.split('=')[0]?.trim() ?? '')
    .filter((id) => id !== '')
  return new Set([MAIN_AGENT, ...ids, ...clawRouting(env).agents.map((agent) => agent.id)])
}

/**
 * The agents placed on a worker (`LOOPCLAW_AGENT_WORKERS`). A placement needs the hub, which exists
 * only with the control plane and device pairing, and an agent this instance has; either missing
 * refuses the start.
 */
export function workerPlacements(
  env: Readonly<Record<string, string | undefined>>,
  hub: WorkerDispatch | undefined,
): ReadonlyMap<string, AgentWorkerPlacement> {
  const placements = readAgentWorkers(env)
  if (placements.size === 0) return placements
  if (hub === undefined) {
    throw new LoopClawConfigError(
      'LOOPCLAW_AGENT_WORKERS needs paired workers: set LOOPCLAW_CONTROL_TOKEN and LOOPCLAW_STATE_DIR so devices can pair',
      { variable: 'LOOPCLAW_AGENT_WORKERS' },
    )
  }
  const known = knownAgents(env)
  for (const agent of placements.keys()) {
    if (!known.has(agent)) {
      throw new LoopClawConfigError(`LOOPCLAW_AGENT_WORKERS places agent ${agent}, which is neither main nor in LOOPCLAW_AGENTS`, {
        variable: 'LOOPCLAW_AGENT_WORKERS',
      })
    }
  }
  return placements
}

/**
 * The session agent of a placed agent: every turn of session `sessionId` runs on the worker, which
 * keeps the conversation under that id. A new generation (`/new`) is a new id, so a new conversation
 * there too. Disposing it cancels a turn still running.
 */
export function workerSessionAgent(hub: WorkerDispatch, placement: AgentWorkerPlacement, sessionId: string): SessionAgent {
  return createWorkerTurnAgent({
    hub,
    worker: placement.worker,
    session: sessionId,
    ...(placement.model === undefined ? {} : { model: placement.model }),
  })
}

/**
 * The hub paired workers connect to on `/control`, made only when an agent is placed on a worker and
 * devices can pair (a control token and a state directory); otherwise `workerPlacements` refuses the
 * start, naming what is missing.
 */
export function workerHubFor(
  env: Readonly<Record<string, string | undefined>>,
  controlToken: string | undefined,
  stateDir: string | undefined,
  write: (line: string) => void,
): WorkerHub | undefined {
  if (readAgentWorkers(env).size === 0 || controlToken === undefined || stateDir === undefined) return undefined
  return createWorkerHub({ log: (line) => write(`loopclaw: ${line}`) })
}
