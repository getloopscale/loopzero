import { AgentTemplateError, agentTemplateJobs, type AgentTemplateRuntime } from 'loopzero-agents/templates'
import { SCHEDULE_INBOX_PLATFORM } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { readNamedAgents } from '../routing/routing-env.js'

/**
 * OC-130: the automations of every `LOOPCLAW_AGENTS` agent made from a template
 * (`loopclaw templates create`), read from its workspace at start. Each runs as its agent and
 * answers into the local inbox under the agent's id, since a template names no chat to deliver to.
 * A workspace not made from a template brings nothing. A record or `.mcp.json` that cannot be read
 * refuses the start, naming the agent.
 */
export async function readAgentAutomations(
  env: Readonly<Record<string, string | undefined>>,
): Promise<AgentTemplateRuntime[]> {
  const found: AgentTemplateRuntime[] = []
  for (const profile of readNamedAgents(env)) {
    let runtime: AgentTemplateRuntime | undefined
    try {
      runtime = await agentTemplateJobs(profile.workspace, {
        agentId: profile.id,
        target: { platform: SCHEDULE_INBOX_PLATFORM, channelId: profile.id },
        env,
      })
    } catch (error) {
      if (!(error instanceof AgentTemplateError)) throw error
      // The template error's message names the file and the field; the config error carries it whole.
      throw new LoopClawConfigError(`LOOPCLAW_AGENTS: agent ${profile.id}: ${error.message}`, {
        variable: 'LOOPCLAW_AGENTS',
      })
    }
    if (runtime !== undefined) found.push(runtime)
  }
  return found
}
