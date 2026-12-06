// OC-130: the owner's direct chat with an agent made from a template may hold the template's MCP
// servers and accepted plugins, which otherwise reach only its scheduled automations. Off by default:
// a chat agent holds no server and no plugin (`src/tools/tool-registry.ts`, OC-75), and this is the
// one exception, for the one chat whose sender may already run anything on the instance.
import type { AgentOptions } from 'loopzero-sdk'
import { AgentTemplateError, agentTemplateJobs, type AgentTemplateRuntime } from 'loopzero-agents/templates'
import { SCHEDULE_INBOX_PLATFORM } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { readNamedAgents } from '../routing/routing-env.js'

type Env = Readonly<Record<string, string | undefined>>

/** `LOOPCLAW_TEMPLATE_OWNER_CHAT`: `on`, or unset for off. Any other value refuses the start. */
export function readTemplateOwnerChat(env: Env): boolean {
  const value = env.LOOPCLAW_TEMPLATE_OWNER_CHAT?.trim() ?? ''
  if (value === '') return false
  if (value === 'on') return true
  throw new LoopClawConfigError(`LOOPCLAW_TEMPLATE_OWNER_CHAT must be "on" or unset, not "${value}"`, {
    variable: 'LOOPCLAW_TEMPLATE_OWNER_CHAT',
  })
}

/**
 * The template of each `LOOPCLAW_AGENTS` agent, read from its workspace on first use and kept: an
 * agent not made from a template resolves `undefined`. A record that cannot be read fails the
 * opening, naming the agent, as it refuses the automations at start.
 */
export function templateRuntimes(env: Env): (agentId: string) => Promise<AgentTemplateRuntime | undefined> {
  const profiles = new Map(readNamedAgents(env).map((profile) => [profile.id, profile.workspace]))
  const read = new Map<string, Promise<AgentTemplateRuntime | undefined>>()
  return (agentId) => {
    const workspace = profiles.get(agentId)
    if (workspace === undefined) return Promise.resolve(undefined)
    let runtime = read.get(agentId)
    if (runtime === undefined) {
      runtime = agentTemplateJobs(workspace, { agentId, target: { platform: SCHEDULE_INBOX_PLATFORM, channelId: agentId }, env }).catch(
        (error: unknown) => {
          read.delete(agentId)
          if (!(error instanceof AgentTemplateError)) throw error
          throw new LoopClawConfigError(`LOOPCLAW_AGENTS: agent ${agentId}: ${error.message}`, { variable: 'LOOPCLAW_AGENTS' })
        },
      )
      read.set(agentId, runtime)
    }
    return runtime
  }
}

/**
 * `options` with the template's MCP servers and the plugins of its workspace, which the SDK loads
 * only when they were accepted with the template and are trusted. The servers named by the options
 * already win no name: a template server replaces none of LoopClaw's.
 */
export function withTemplateExtensions(options: AgentOptions, runtime: AgentTemplateRuntime): AgentOptions {
  const sources = new Set([...(options.local?.settingSources ?? []), 'plugins' as const])
  return {
    ...options,
    mcpServers: { ...runtime.mcpServers, ...options.mcpServers },
    local: { ...options.local, cwd: runtime.workspace, settingSources: [...sources] },
  }
}
