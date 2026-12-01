import { LoopClawConfigError } from '../control-plane/errors.js'
import { requireModel } from '../control-plane/settings.js'
import { TOOL_PROFILES, type ToolProfile } from '../tools/tool-profiles.js'
import { BUILT_TOOL_NAMES } from '../tools/tool-names.js'
import { clawRouting, listClaws } from './claws.js'
import { MAIN_AGENT, readNamedAgents } from './routing-env.js'

type Env = Readonly<Record<string, string | undefined>>

/** The model variable each agent may override with `LOOPCLAW_AGENT_MODELS`. */
const MODELS_VARIABLE = 'LOOPCLAW_AGENT_MODELS'
/** The variable that gives each agent its own tool profile (OC-79, OC-81). */
export const AGENT_TOOL_PROFILES_VARIABLE = 'LOOPCLAW_AGENT_TOOL_PROFILES'

/** What an agent other than the instance's own may set for itself, beyond its workspace. */
export interface AgentSettings {
  /** The model the agent's chat sessions run on; absent means `LOOPCLAW_MODEL`. */
  readonly model?: string
  /** The tool profile of an owner's direct chat answered by the agent; absent means `LOOPCLAW_TOOL_PROFILE`. */
  readonly toolProfile?: ToolProfile
  /**
   * A claw's `tools` (its `claw.json`): the only tools its direct chats may hold, within whatever
   * profile applies. It only narrows, as an agent's `tools.allow` does in OpenClaw; absent, the
   * profile is whole.
   */
  readonly toolAllow?: readonly string[]
}

/** Every agent id the instance knows: `main`, the `LOOPCLAW_AGENTS` ids and the installed claws. */
function knownAgents(env: Env): ReadonlySet<string> {
  return new Set([MAIN_AGENT, ...readNamedAgents(env).map((agent) => agent.id), ...clawRouting(env).agents.map((agent) => agent.id)])
}

/** `<agent>=<value>` pairs, comma separated; a blank variable is none. */
function pairs(env: Env, variable: string, known: ReadonlySet<string>): Map<string, string> {
  const found = new Map<string, string>()
  const raw = env[variable]?.trim() ?? ''
  if (raw === '') return found
  for (const entry of raw.split(',').map((part) => part.trim())) {
    const equals = entry.indexOf('=')
    const agent = entry.slice(0, Math.max(equals, 0)).trim()
    const value = entry.slice(equals + 1).trim()
    if (equals < 1 || value === '') throw new LoopClawConfigError(`${variable} must be <agent>=<value> pairs separated by commas`, { variable })
    if (!known.has(agent)) {
      throw new LoopClawConfigError(`${variable} names agent ${agent}, which is neither main, in LOOPCLAW_AGENTS nor an installed claw`, { variable })
    }
    if (found.has(agent)) throw new LoopClawConfigError(`${variable} sets agent ${agent} twice`, { variable })
    found.set(agent, value)
  }
  return found
}

/**
 * Per-agent settings (OC-81): `LOOPCLAW_AGENT_MODELS=work=openrouter/anthropic/claude-sonnet-4.5`
 * runs that agent's chat sessions on its own model, whose key the start checks as it checks
 * `LOOPCLAW_MODEL`'s; `LOOPCLAW_AGENT_TOOL_PROFILES=work=messaging` gives an owner's direct chat
 * answered by that agent its own tool profile. Read once at start; anything malformed or a model
 * without a key refuses the start, naming the variable.
 */
export function readAgentSettings(env: Env): ReadonlyMap<string, AgentSettings> {
  const known = knownAgents(env)
  const models = pairs(env, MODELS_VARIABLE, known)
  const profiles = pairs(env, AGENT_TOOL_PROFILES_VARIABLE, known)
  const settings = new Map<string, AgentSettings>()
  for (const [agent, model] of models) {
    // The same check the start runs on LOOPCLAW_MODEL: the provider's key must be there.
    requireModel({ ...env, LOOPCLAW_MODEL: model })
    settings.set(agent, { model })
  }
  for (const [agent, value] of profiles) {
    const toolProfile = TOOL_PROFILES.find((name) => name === value.toLowerCase())
    if (toolProfile === undefined) {
      throw new LoopClawConfigError(`${AGENT_TOOL_PROFILES_VARIABLE} gives agent ${agent} "${value}"; a profile is one of ${TOOL_PROFILES.join(', ')}`, {
        variable: AGENT_TOOL_PROFILES_VARIABLE,
      })
    }
    settings.set(agent, { ...settings.get(agent), toolProfile })
  }
  for (const claw of listClaws(env)) {
    if (claw.tools.length === 0) continue
    const unknown = claw.tools.filter((name) => !BUILT_TOOL_NAMES.includes(name))
    if (unknown.length > 0) {
      throw new LoopClawConfigError(`claw ${claw.id}: claw.json "tools" names ${unknown.join(', ')}, which LoopClaw does not build (${BUILT_TOOL_NAMES.join(', ')})`, {
        variable: 'LOOPCLAW_STATE_DIR',
      })
    }
    settings.set(claw.id, { ...settings.get(claw.id), toolAllow: claw.tools })
  }
  return settings
}

/** `env` as an agent's chat sessions read it: its own model in place of `LOOPCLAW_MODEL`. */
export function envForAgent<E extends Env>(env: E, settings: AgentSettings | undefined): E {
  return settings?.model === undefined ? env : { ...env, LOOPCLAW_MODEL: settings.model }
}
