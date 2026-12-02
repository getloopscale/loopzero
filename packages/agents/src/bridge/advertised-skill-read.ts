// #1855 — kept out of sdk-adapter.ts on purpose: that file is already ~990 lines (lint max-lines is 500), and the
// advertised-mode reader plus its PATH check are self-contained.
import type { InlineSkill } from 'loopzero-sdk'
import type { Skill } from 'loopzero-sdk/skills'

import { isSkillDisclosed } from '../skill-layers/skill-disclosure.js'

import type { CompiledAgentOptions } from './agent-compiler.js'
import { BUILD_WIRED_SKILL_READERS } from './compiled-wiring.js'

/** What the SDK agent exposes of its own skills: the public listing, and the manager behind it. */
interface ListsSkills {
  /** The `SkillsManager` the SDK builds every `<skills>` listing from; `refresh()` re-reads it. */
  readonly skillsManager?: {
    /** True only when the trust gate granted the project root; a refresh then re-reads it legitimately. */
    readonly settingSourcesIncludeProject?: boolean
    readonly list: () => Promise<readonly (Skill | InlineSkill)[]>
  }
}

type ReadSource = () => Promise<readonly (InlineSkill | Skill)[]>

/** The runtime surface this wiring needs; `SdkRuntime` satisfies it structurally. */
interface WireRuntime {
  Agent: { getOrCreate: (id: string, opts: Record<string, unknown>) => Promise<unknown> }
  defineSkillReadTool?: (source: readonly InlineSkill[] | ReadSource) => unknown
}

interface Holder {
  agent?: ListsSkills
  /** Keys of the skills the manager listed when the agent was created: the post-trust-gate roots. */
  roots?: Set<string>
}

/** A filesystem skill is identified by its file; an inline one has none, so by name. */
function skillKey(s: Skill | InlineSkill): string {
  return (s as { source?: string }).source ?? `inline:${s.name}`
}

/**
 * #1855 — the skills `skill_read` serves in `'advertised'` mode, read on EVERY call from the SDK
 * agent's own skills manager: the same live snapshot the `<skills>` block is built from, so the trust
 * gate, `skills.enabled`, compat roots, plugin bundles, root precedence AND a later refresh are the
 * SDK's resolution, not a second one. Nothing is re-discovered from disk here; the disclosure flags
 * come from the manager's own skills. A refresh (`agent.reload()`) re-discovers project roots even
 * when the trust gate withheld them at creation, so when the gate withheld the project root only the skills the manager listed
 * at creation (keyed by source file) stay readable, and when it granted it the current snapshot is served; their bodies and flags still follow refreshes.
 * Without the manager (a peer that hides it) nothing is served: the public
 * listing lacks the disclosure flags, so it cannot tell a hidden skill from a listed one.
 *
 * A function-valued `skills` never reaches the SDK from this bridge: the request path resolves it to a
 * static `enabled` list first, so the agent's manager is the one every listing is built from. That is
 * why this reader serves a snapshot while `createSkillLayers` (`loopzero-agents/skills`) re-reads disk:
 * an agent given a function-valued `skills` gets a fresh manager per send that the SDK does not expose.
 * Both apply the one disclosure rule, `isSkillDisclosed`, over the SDK's `binaryOnPath`.
 */
async function advertisedSkills(holder: Holder): Promise<(InlineSkill | Skill)[]> {
  const manager = holder.agent?.skillsManager
  if (manager !== undefined && holder.roots !== undefined) {
    const roots = holder.roots
    // Project roots granted: the manager's current snapshot IS the listing, new skills included.
    // Withheld: a refresh would still discover them, so only the creation-time set is served.
    const granted = manager.settingSourcesIncludeProject === true
    return (await manager.list()).filter(
      (s) => (granted || roots.has(skillKey(s))) && isSkillDisclosed(s),
    )
  }
  // Fail closed: the public listing carries no disclosure flags, so without the manager nothing is served.
  return []
}

/**
 * Auto-wire `skill_read`. Inline mode (default): an inline skill lists by name + description only,
 * so registering one implies wanting it readable, unless the prompt hides it (`isSkillDisclosed`:
 * `disableModelInvocation`, or a required binary missing from PATH). `'advertised'` (#1855): everything the `<skills>`
 * block lists, resolved lazily from the agent the SDK builds. Skipped when the effective tool list
 * (compiled tools and per-run `sdkTools`) already carries a `skill_read`, or when the loaded SDK
 * predates `defineSkillReadTool`. Returns the runtime to create the agent with.
 */
export function wireInlineSkillRead<R extends WireRuntime>(
  sdkTools: unknown[],
  rt: R,
  compiled: CompiledAgentOptions,
): R {
  const define = rt.defineSkillReadTool
  if (
    define === undefined ||
    sdkTools.some((t) => (t as { name?: string }).name === 'skill_read')
  ) {
    return rt
  }
  if (compiled.skillsRead !== 'advertised') {
    const inline = compiled.skills?.inline
    if (inline !== undefined && inline.length > 0) {
      // The prompt leaves out a skill the model may not invoke or cannot run, so the reader does too
      // (#22). A function source re-checks PATH on each read, like the advertised reader.
      const reader = define(() => Promise.resolve(inline.filter((s) => isSkillDisclosed(s))))
      if (typeof reader === 'object' && reader !== null)
        BUILD_WIRED_SKILL_READERS.set(reader, 'inline')
      sdkTools.push(reader)
    }
    return rt
  }
  // Resolved on each read from the agent the SDK built, so it follows the manager's current snapshot.
  const holder: Holder = {}
  const reader = define(() => advertisedSkills(holder))
  if (typeof reader === 'object' && reader !== null)
    BUILD_WIRED_SKILL_READERS.set(reader, 'advertised')
  sdkTools.push(reader)
  return {
    ...rt,
    Agent: {
      ...rt.Agent,
      getOrCreate: async (id, opts) => {
        const agent = await rt.Agent.getOrCreate(id, opts)
        holder.agent = agent as ListsSkills
        const listed = await holder.agent.skillsManager?.list()
        if (listed !== undefined) holder.roots = new Set(listed.map(skillKey))
        return agent
      },
    },
  }
}
