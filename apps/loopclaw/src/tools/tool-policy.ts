import { senderKey } from 'loopzero-gateway'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { AgentSettings } from '../routing/agent-settings.js'
import { BUILT_TOOL_NAMES } from './tool-names.js'
import { readToolProfile, TOOL_PROFILES, type ToolProfile } from './tool-profiles.js'

type Env = Readonly<Record<string, string | undefined>>

const DENY_VARIABLE = 'LOOPCLAW_TOOL_DENY'

/** The instance profile when `LOOPCLAW_HOST_TOOLS=on` and `LOOPCLAW_TOOL_PROFILE` is unset: every tool but the interactive shell. */
export const HOST_TOOLS_DEFAULT_PROFILE: ToolProfile = 'coding'
const SENDER_VARIABLE = 'LOOPCLAW_SENDER_TOOL_PROFILES'

/**
 * Which tools an owner's direct chat holds (OC-79): a profile chosen per sender, then per agent,
 * then for the instance, less the tools denied everywhere.
 */
export interface ChatToolPolicy {
  /** The profile of a direct chat with `sender` on `platform`, answered by `agent`; undefined gives no tool. */
  profileFor(platform: string, sender: string, agent: string): ToolProfile | undefined
  /** Tools no chat profile holds, whatever it lists. */
  readonly deny: readonly string[]
  /** The tools a direct chat answered by `agent` may not hold: `deny`, plus all a claw's manifest leaves out. */
  denyFor(agent: string): readonly string[]
}

function list(env: Env, variable: string): string[] {
  return (env[variable] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function bad(variable: string, detail: string): LoopClawConfigError {
  return new LoopClawConfigError(`${variable} ${detail}`, { variable })
}

/**
 * `LOOPCLAW_TOOL_DENY=shell_exec,web_fetch` takes tools out of every chat profile; a name LoopClaw
 * does not build refuses the start, so a typo is not read as a denial that worked.
 * `LOOPCLAW_SENDER_TOOL_PROFILES=telegram:12345=coding,slack:U1=minimal` gives one owner's direct
 * chat its own profile, over the agent's (`LOOPCLAW_AGENT_TOOL_PROFILES`) and the instance's
 * (`LOOPCLAW_TOOL_PROFILE`). Only an owner holds tools in a chat, so naming anyone else refuses the
 * start. Read once at start.
 */
export function readChatToolPolicy(
  env: Env,
  isOwner: (platform: string, sender: string) => boolean,
  agents: ReadonlyMap<string, AgentSettings>,
): ChatToolPolicy {
  // getloopscale/loopzero#52: with host tools on and no profile set, an owner's direct chat held no
  // tool at all, so LOOPCLAW_HOST_TOOLS=on alone gave the owner no shell. `coding` is the default.
  const instance = readToolProfile(env) ?? (env.LOOPCLAW_HOST_TOOLS === 'on' ? HOST_TOOLS_DEFAULT_PROFILE : undefined)
  const deny = list(env, DENY_VARIABLE)
  for (const name of deny) {
    if (!BUILT_TOOL_NAMES.includes(name)) throw bad(DENY_VARIABLE, `names ${name}, which is not a LoopClaw chat tool (${BUILT_TOOL_NAMES.join(', ')})`)
  }
  const senders = new Map<string, ToolProfile>()
  for (const entry of list(env, SENDER_VARIABLE)) {
    const equals = entry.lastIndexOf('=')
    const target = entry.slice(0, Math.max(equals, 0))
    const colon = target.indexOf(':')
    const platform = target.slice(0, Math.max(colon, 0)).trim()
    const sender = target.slice(colon + 1).trim()
    const profile = TOOL_PROFILES.find((name) => name === entry.slice(equals + 1).trim().toLowerCase())
    if (equals < 1 || colon < 1 || sender === '' || profile === undefined) {
      throw bad(SENDER_VARIABLE, `must be <platform>:<sender>=<profile> pairs separated by commas, the profile one of ${TOOL_PROFILES.join(', ')}`)
    }
    if (!isOwner(platform, sender)) throw bad(SENDER_VARIABLE, `names ${platform}:${sender}, who is not an owner; only an owner's direct chat holds tools`)
    senders.set(senderKey(platform, sender), profile)
  }
  return {
    deny,
    denyFor: (agent) => {
      const allow = agents.get(agent)?.toolAllow
      return allow === undefined ? deny : [...new Set([...deny, ...BUILT_TOOL_NAMES.filter((name) => !allow.includes(name))])]
    },
    profileFor: (platform, sender, agent) => senders.get(senderKey(platform, sender)) ?? agents.get(agent)?.toolProfile ?? instance,
  }
}
