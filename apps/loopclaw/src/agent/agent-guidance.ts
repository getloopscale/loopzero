import { AgentGuidanceError, loadAgentGuidance, type AgentGuidance } from 'loopzero-agents/config'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

/**
 * `LOOPCLAW_AGENT_GUIDANCE_DIR` (OC-124): an absolute directory of shared instruction files, kept
 * where no agent can write. `LOOPCLAW_AGENT_GUIDANCE_AGENTS` names the agents that receive them
 * (`main` is the instance's own agent, the others are `LOOPCLAW_AGENTS` ids and installed claws),
 * and `LOOPCLAW_AGENT_GUIDANCE_PREPEND` / `LOOPCLAW_AGENT_GUIDANCE_APPEND` list the files, comma
 * separated, placed before or after each agent's persona. Unset directory: off.
 *
 * The files are read here, at start, and the snapshot is what every session gets: an edited file
 * takes effect at the next start. A file the guidance refuses refuses the start, naming its position
 * in the lists and never its path or content.
 */
export function readAgentGuidance(env: Env): AgentGuidance | undefined {
  const directory = env.LOOPCLAW_AGENT_GUIDANCE_DIR?.trim() ?? ''
  if (directory === '') return undefined
  try {
    return loadAgentGuidance({
      directory,
      agents: list(env.LOOPCLAW_AGENT_GUIDANCE_AGENTS),
      prepend: list(env.LOOPCLAW_AGENT_GUIDANCE_PREPEND),
      append: list(env.LOOPCLAW_AGENT_GUIDANCE_APPEND),
    })
  } catch (error) {
    if (!(error instanceof AgentGuidanceError)) throw error
    throw new LoopClawConfigError(`LOOPCLAW_AGENT_GUIDANCE_*: ${error.message}`, {
      variable: 'LOOPCLAW_AGENT_GUIDANCE_DIR',
    })
  }
}

/** `systemPrompt` with the guidance for `agentId` around it; unchanged without guidance. */
export function withAgentGuidance(
  guidance: AgentGuidance | undefined,
  systemPrompt: string,
  agentId: string,
): string {
  return guidance === undefined ? systemPrompt : guidance.apply(systemPrompt, agentId)
}
