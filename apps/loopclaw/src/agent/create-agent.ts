import { Agent, SkillReadTool } from 'loopzero-sdk'
import type { CustomTool, HookApprovalGate, MemorySettings, InlineSkill, McpServerConfig, ModelSelection, Plugin, SDKAgent } from 'loopzero-sdk'
import { binaryOnPath, resolveSkillRoots, type Skill } from 'loopzero-sdk/skills'

import { custodianSkills } from '../skills/custodian.js'
import { discoverWinners, legacyRequiresSkills } from '../skills/legacy-compat.js'
import { bundledSkills } from '../skills/registry.js'
import type { StoredForeignImport } from 'loopzero-agents/foreign-setup'
import type { AgentTelemetry } from '../telemetry/otel.js'
import type { AgentToolOptions } from '../tools/tool-registry.js'
import { createHookApprovalGate } from './hook-approval.js'
import { untrustedContentSendOptions, type UntrustedContentSendOptions } from './untrusted-content.js'

/**
 * The SDK's local options LoopClaw sets. `hooks` is on every agent (B-397 FR-007): the SDK reads a
 * hook gate only here, and throws on a top-level `hooks`. `settingSources` has `project` once a
 * hook fingerprint is approved; the gate still vets every hook command. Whoever adds `cwd` or
 * `sessionDir` merges them into this object, so the gate is never dropped.
 */
export interface LoopClawLocalOptions {
  readonly hooks: HookApprovalGate
  readonly cwd?: string
  readonly sessionDir?: string
  /**
   * `'plugins'` for an agent given a plugin workspace (OC-75), `'project'` when the owner approved
   * at least one hook fingerprint (OC-87); absent loads neither.
   */
  readonly settingSources?: Array<'plugins' | 'project'>
}

/** The `SkillsSettings` fields LoopClaw sets. */
export interface LoopClawSkills {
  readonly bundledDirs: string[]
  /** The first directory again: with the `project` source on the SDK reads `skillsDir` instead of its own project and plugin skill roots. */
  readonly skillsDir?: string
  readonly inline: InlineSkill[]
}

/** The thinking levels `LOOPCLAW_THINKING` accepts (OC-48). */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

/** The level `LOOPCLAW_THINKING` names; unset or blank is `undefined`, anything else is refused. */
export function parseThinkingLevel(value: string | undefined): ThinkingLevel | undefined {
  const trimmed = value?.trim().toLowerCase()
  if (trimmed === undefined || trimmed === '') return undefined
  if ((THINKING_LEVELS as readonly string[]).includes(trimmed)) return trimmed as ThinkingLevel
  throw new Error(`LOOPCLAW_THINKING must be one of ${THINKING_LEVELS.join(', ')}`)
}

/**
 * The models `LOOPCLAW_MODEL_FALLBACK` names (OC-47), in the order they are tried: one id, or
 * several separated by commas. A name written twice is tried once; unset or blank names none.
 */
export function parseFallbackModels(value: string | undefined): string[] {
  const names = (value ?? '').split(',').map((name) => name.trim())
  return [...new Set(names.filter((name) => name !== ''))]
}

/** The options every LoopClaw agent is created with, every one of them. */
export interface LoopClawAgentOptions<Model extends string | ModelSelection = string> {
  /** The `LOOPCLAW_MODEL` string in the process; a `{ id, url }` selection in the stub tests. */
  readonly model: Model
  readonly apiKey: string
  /** The SDK registers an unsandboxed `shell` on every local agent; no LoopClaw agent gets it. */
  readonly withheldBuiltinTools: readonly 'shell'[]
  /** Off unless the caller passes SDK memory settings with a `directory`: a default would write transcripts under `.loopzero/memory/` in the cwd. */
  readonly memory: MemorySettings
  readonly local: LoopClawLocalOptions
  readonly tools?: CustomTool[]
  readonly plugins?: Plugin[]
  /**
   * Empty on every agent but a `/control` agent with an import, which has the import's instructions and
   * read-only memory (FR-008). The SDK adds the explanation of the tool-output tag when `delimit` is on.
   */
  readonly systemPrompt: string
  /** The SDK reads these per send; set once here, so no send site passes them (OC-88). */
  readonly sendDefaults: UntrustedContentSendOptions
  /** Models the SDK reruns a turn on when the primary fails before any output (`LOOPCLAW_MODEL_FALLBACK`, OC-47). */
  readonly modelFallback?: { readonly models: string[] }
  /**
   * The SDK's `SkillsSettings`: `bundledDirs` (workspace, then user; the SDK takes the
   * first skill of a name) and `inline` (custodian, import, legacy `requires:` skills).
   */
  readonly skills?: LoopClawSkills
  /**
   * Rebuilds `skills`. The SDK evaluates it on every `send()` (a `skills` resolver, see
   * `withSdkSkills`), so a skill installed into the workspace after a session opened is offered on
   * that session's next turn, and `skill_read` reads the same fresh list (OC-72).
   */
  readonly skillsRefresh?: () => Promise<LoopClawSkills>
  /**
   * Only on a `/control` agent: its browser server with `LOOPCLAW_BROWSER=on`, the servers its
   * external tools file names, and an import's servers with `LOOPCLAW_IMPORTED_MCP` on; never on
   * a chat agent.
   */
  readonly mcpServers?: Record<string, McpServerConfig>
  /** SDK telemetry, present only with `LOOPCLAW_OTEL=on` (B-400 FR-006); never prompt content. */
  readonly telemetry?: AgentTelemetry
  /** `LOOPCLAW_THINKING` (OC-48), handed to the SDK inside `model.params`; absent leaves the model's default. */
  readonly thinking?: ThinkingLevel
  /** `LOOPCLAW_MODEL_KEYS` (OC-47): the SDK is given this pool in place of `apiKey` and rotates through it. */
  readonly keyPool?: { readonly provider: string; readonly keys: readonly string[] }
}

/** An import handed to a `/control` agent, and whether its MCP servers are on (`LOOPCLAW_IMPORTED_MCP`). */
export interface AgentImport {
  readonly setup: StoredForeignImport
  readonly mcp: boolean
}

export interface LoopClawAgentInput<Model extends string | ModelSelection> {
  readonly model: Model
  readonly apiKey: string
  /** The published tools and the path veto (`agentToolOptions`); absent for an agent with no tool. */
  readonly toolOptions?: AgentToolOptions
  /** A migration import (FR-008); absent for every channel and session agent (FR-009). */
  readonly imported?: AgentImport
  /** The hook fingerprints the owner approved (`LOOPCLAW_APPROVED_HOOKS`); absent refuses every hook. */
  readonly approvedHooks?: ReadonlySet<string>
  /** SDK telemetry for every agent while `LOOPCLAW_OTEL=on` (B-400 FR-006). */
  readonly telemetry?: AgentTelemetry
  readonly thinking?: ThinkingLevel
  readonly keyPool?: { readonly provider: string; readonly keys: readonly string[] }
  /** The `LOOPCLAW_PROVIDERS` plugins (OC-119); added to every agent so `<provider>/<model>` resolves. */
  readonly providers?: readonly Plugin[]
  /** A workspace whose `.loopzero/plugins/` holds installed, trusted plugins (OC-75); absent loads none. */
  readonly pluginWorkspace?: string
  /** A directory holding `<skill>/SKILL.md` folders (`<workspace>/skills`), offered to the agent; absent offers none. */
  readonly skillsDir?: string
  /** The user's skills directory; a workspace skill of the same name wins over it. */
  readonly userSkillsDir?: string
  /**
   * More skill directories after the user's, in order: the person's own skill library (OC-140) and
   * the framework's creative skills (OC-143). A workspace or user skill of the same name wins.
   */
  readonly extraSkillDirs?: readonly string[]
  /** The system agent (the owner's `/control` agent) also gets the custodian skills (OC-137). */
  readonly custodian?: boolean
}

/**
 * The one place an agent's options are assembled: memory off, the builtin `shell` withheld and the
 * hook gate, always, plus the tool options when the agent has tools.
 */
export function loopClawAgentOptions<Model extends string | ModelSelection>(
  input: LoopClawAgentInput<Model>,
): LoopClawAgentOptions<Model> {
  const base = {
    model: input.model,
    apiKey: input.apiKey,
    withheldBuiltinTools: ['shell'] as const,
    memory: input.toolOptions?.memory ?? ({ enabled: false } as const),
    systemPrompt: '',
    sendDefaults: untrustedContentSendOptions(),
    local: {
      hooks: createHookApprovalGate(input.approvedHooks ?? new Set()),
      ...(input.pluginWorkspace === undefined ? {} : { cwd: input.pluginWorkspace }),
      ...settingSourcesFor(input),
    },
    ...(input.telemetry === undefined ? {} : { telemetry: input.telemetry }),
    ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    ...(input.keyPool === undefined ? {} : { keyPool: input.keyPool }),
  }
  const withTools: LoopClawAgentOptions<Model> = input.toolOptions === undefined ? base : withToolOptions(base, input.toolOptions)
  // `bundledDirs` rather than `skillsDir`: the SDK reads `skillsDir` only with the `project` setting
  // source, which would also load project hooks. It takes the first skill of a name, so workspace first.
  const dirs = explicitSkillRoots(input)
  const custodian = input.custodian === true ? custodianSkills() : []
  const imported = input.imported?.setup.skills ?? []
  const withSkills: LoopClawAgentOptions<Model> = {
    ...withTools,
    skills: { ...dirSettings(dirs), inline: mergeByName(imported, custodian, bundledSkills()) },
    // Roots are listed again each turn: a plugin skill folder added mid-session is found.
    skillsRefresh: async () => resolveSkills(await skillRoots(input), imported, custodian),
  }
  const importedOptions = input.imported === undefined ? withSkills : withImport(withSkills, input.imported)
  const skilled = withSkillRead(withProviders(importedOptions, input.providers))
  const suffix = input.toolOptions?.systemPromptSuffix
  return suffix === undefined || suffix === '' ? skilled : { ...skilled, systemPrompt: `${skilled.systemPrompt}\n\n${suffix}` }
}

/**
 * The setting sources an agent loads: `plugins` for a plugin workspace, and `project` only once an
 * approved hook fingerprint exists, so the SDK reads project hooks that the gate then vets one by one.
 */
function settingSourcesFor(input: LoopClawAgentInput<string | ModelSelection>): { settingSources?: Array<'plugins' | 'project'> } {
  const sources: Array<'plugins' | 'project'> = []
  if (input.pluginWorkspace !== undefined) sources.push('plugins')
  if (input.approvedHooks !== undefined && input.approvedHooks.size > 0) sources.push('project')
  return sources.length === 0 ? {} : { settingSources: sources }
}

function projectSourceOn(input: LoopClawAgentInput<string | ModelSelection>): boolean {
  return input.approvedHooks !== undefined && input.approvedHooks.size > 0
}

/**
 * The directories skills are read from before any project discovery: workspace, then user. The SDK takes
 * the first skill of a name, so workspace wins.
 */
function explicitSkillRoots(input: LoopClawAgentInput<string | ModelSelection>): string[] {
  return [input.skillsDir, input.userSkillsDir, ...(input.extraSkillDirs ?? [])].filter((dir): dir is string => dir !== undefined)
}

/**
 * Every directory skills are discovered from, in precedence order: workspace, user, then, with the `project`
 * source on, the project roots (`.loopzero`, and the compat adapters `.loopzero/config.json` lists) and each
 * plugin's `skills` folder, as the SDK's `resolveSkillRoots` reports them. The SDK, the `requires:` adapter
 * and `skill_read` all use this one list.
 */
async function skillRoots(input: LoopClawAgentInput<string | ModelSelection>): Promise<string[]> {
  const roots = explicitSkillRoots(input)
  if (!projectSourceOn(input)) return roots
  const found = await resolveSkillRoots({ cwd: input.pluginWorkspace ?? process.cwd(), settingSources: ['project', 'plugins'] })
  return [...roots, ...found.filter((root) => root.kind === 'project' || root.kind === 'plugin').map((root) => root.dir)]
}

/** `options` with the custom provider plugins after its own. */
function withProviders<Model extends string | ModelSelection>(options: LoopClawAgentOptions<Model>, providers: readonly Plugin[] | undefined): LoopClawAgentOptions<Model> {
  return providers === undefined || providers.length === 0 ? options : { ...options, plugins: [...(options.plugins ?? []), ...providers] }
}

/** `base` plus the tool options: the tools, the plugins, and the browser and external servers. */
function withToolOptions<Model extends string | ModelSelection>(
  base: LoopClawAgentOptions<Model>,
  toolOptions: AgentToolOptions,
): LoopClawAgentOptions<Model> {
  const { tools, plugins, mcpServers } = toolOptions
  // Copied one level: the SDK takes mutable arrays and maps, so each agent gets its own list and
  // its own server map; a server's own `headers`, `env` and `args` are shared, and the SDK reads them only.
  return {
    ...base,
    tools: [...tools],
    plugins: [...plugins],
    ...(mcpServers === undefined ? {} : { mcpServers: { ...mcpServers } }),
  }
}

/** The import's instructions, then its memory under a read-only heading. */
function importedPrompt(setup: StoredForeignImport): string {
  const memory = setup.memory === '' ? '' : `## Imported memory (read-only)\n\n${setup.memory}`
  return [setup.instructions, memory].filter((part) => part !== '').join('\n\n')
}

/**
 * `options` plus what the import gives a `/control` agent (FR-008): the system prompt and the MCP servers only when they are on. Memory stays off and
 * `shell` withheld, as for every agent.
 */
function withImport<Model extends string | ModelSelection>(
  options: LoopClawAgentOptions<Model>,
  imported: AgentImport,
): LoopClawAgentOptions<Model> {
  const { setup, mcp } = imported
  const hasServers = mcp && Object.keys(setup.mcpServers).length > 0
  return {
    ...options,
    systemPrompt: importedPrompt(setup),
    // The browser server and the external tools file's servers keep their names: an imported
    // server with one of them does not replace it.
    ...(hasServers ? { mcpServers: { ...setup.mcpServers, ...options.mcpServers } } : {}),
  }
}

/**
 * The directory settings. `skillsDir` names the first root again, so that when the `project` source
 * is on the SDK does not search its own project and plugin roots ahead of ours: `skillRoots` already
 * lists them, in order, and the adapter and `skill_read` read the same list. Without `project` the SDK ignores it.
 */
function dirSettings(dirs: string[]): Pick<LoopClawSkills, 'bundledDirs' | 'skillsDir'> {
  return { bundledDirs: dirs, ...(dirs[0] === undefined ? {} : { skillsDir: dirs[0] }) }
}

/** Later lists win a name; the SDK also lets an inline skill beat a discovered one, which `resolveSkills` guards against. */
function mergeByName(...lists: ReadonlyArray<readonly InlineSkill[]>): InlineSkill[] {
  const byName = new Map<string, InlineSkill>()
  for (const skill of lists.flat()) byName.set(skill.name, skill)
  return [...byName.values()]
}

/**
 * The skills settings for one turn. A skill folder's skill, as the SDK discovers it (so a skill the SDK
 * rejects does not count), beats an imported, custodian or bundled skill of the same name; a folder
 * skill that still says `requires:` goes inline with its binaries. Rebuilt on every turn (OC-72).
 */
async function resolveSkills(dirs: string[], imported: readonly InlineSkill[], custodian: readonly InlineSkill[]): Promise<LoopClawSkills> {
  const winners = await discoverWinners(dirs)
  const names = new Set(winners.map((skill) => skill.name))
  const ours = mergeByName(imported, custodian, bundledSkills()).filter((skill) => !names.has(skill.name))
  return { ...dirSettings(dirs), inline: [...ours, ...(await legacyRequiresSkills(winners))] }
}

/** Every agent gets `skill_read`, so the model can read a body the prompt block lists by name only. */
function withSkillRead<Model extends string | ModelSelection>(options: LoopClawAgentOptions<Model>): LoopClawAgentOptions<Model> {
  const refresh = options.skillsRefresh
  if (refresh === undefined) return options
  // A function source is re-evaluated on every call, so skill_read stays in step with the refreshed list.
  // It reads only what the model is offered: no skill hidden from it, none whose binary is missing.
  const readable = async (): Promise<Array<InlineSkill | Skill>> => {
    const settings = await refresh()
    const byName = new Map<string, InlineSkill | Skill>()
    for (const skill of await discoverWinners(settings.bundledDirs)) byName.set(skill.name, skill)
    for (const skill of settings.inline) byName.set(skill.name, skill)
    return [...byName.values()].filter((skill) => skill.disableModelInvocation !== true && (skill.requiresBins ?? []).every((bin) => binaryOnPath(bin)))
  }
  return { ...options, tools: [...(options.tools ?? []), SkillReadTool.create(readable)] }
}

/**
 * The `skills` the SDK is given to a session that outlives its turns. A `/control` agent and a
 * WebChat agent are created per turn, so `createLoopClawAgent` reads the folder afresh each time.
 * Freshness comes from here: with `skillsRefresh` it is a resolver the
 * SDK runs on every `send()` (also on a cached `getOrCreate` agent), so the skill list is rebuilt per
 * turn without recreating the session or losing its history.
 */
export function withSdkSkills<T extends { skills?: unknown }>(options: T): Omit<T, 'skillsRefresh'> {
  const { skillsRefresh, ...rest } = options as T & { skillsRefresh?: () => Promise<LoopClawSkills> }
  return skillsRefresh === undefined ? rest : { ...rest, skills: skillsRefresh }
}

/**
 * The model selection with the thinking level on it. The SDK reads a reasoning effort only from
 * `model.params`, so the level rides there; `off` and an unset level leave the model as it was,
 * which is how the SDK is asked for no reasoning.
 */
export function modelWithThinking(model: string | ModelSelection, thinking: ThinkingLevel | undefined): string | ModelSelection {
  if (thinking === undefined || thinking === 'off') return model
  const selection: ModelSelection = typeof model === 'string' ? { id: model } : model
  const others = (selection.params ?? []).filter((param) => param.id !== 'thinking')
  return { ...selection, params: [...others, { id: 'thinking', value: thinking }] }
}

/**
 * The options as the SDK takes them: the skill resolver under `skills`, and the thinking level
 * inside the model selection instead of under a key of its own, which the SDK does not read.
 * Every place that hands LoopClaw's options to `Agent.create` or `Agent.getOrCreate` goes through
 * this, so a level set by `LOOPCLAW_THINKING` or `/think` reaches the provider on every surface.
 */
export function toSdkAgentOptions<T extends { model?: unknown; skills?: unknown; thinking?: unknown; keyPool?: unknown }>(
  options: T,
): Omit<T, 'skillsRefresh' | 'thinking' | 'keyPool'> {
  const { thinking, keyPool, ...withKey } = withSdkSkills(options) as Omit<T, 'skillsRefresh'> & {
    thinking?: ThinkingLevel
    keyPool?: LoopClawAgentOptions['keyPool']
    apiKey?: string
  }
  const { apiKey, ...withoutKey } = withKey
  const rest = { ...withoutKey, ...credentialFor(apiKey, keyPool) }
  const model = (rest as { model?: string | ModelSelection }).model
  return (model === undefined ? rest : { ...rest, model: modelWithThinking(model, thinking) }) as unknown as Omit<
    T,
    'skillsRefresh' | 'thinking' | 'keyPool'
  >
}

/**
 * The credential as the SDK takes it: the pool under `providers.apiKeys` when there is one, and the
 * single key otherwise. Never both, which the SDK refuses.
 */
function credentialFor(
  apiKey: string | undefined,
  keyPool: LoopClawAgentOptions['keyPool'],
): { apiKey?: string; providers?: { routes: never[]; apiKeys: Record<string, string[]> } } {
  if (keyPool !== undefined) return { providers: { routes: [], apiKeys: { [keyPool.provider]: [...keyPool.keys] } } }
  return apiKey === undefined ? {} : { apiKey }
}

/** Create the agent those options describe, through the SDK. */
export async function createLoopClawAgent<Model extends string | ModelSelection>(
  options: LoopClawAgentOptions<Model>,
): Promise<SDKAgent> {
  const skills = options.skillsRefresh === undefined ? options.skills : await options.skillsRefresh()
  return Agent.create({
    model: modelWithThinking(options.model, options.thinking),
    ...credentialFor(options.apiKey, options.keyPool),
    withheldBuiltinTools: [...options.withheldBuiltinTools],
    memory: options.memory,
    local: options.local,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
    systemPrompt: options.systemPrompt,
    sendDefaults: options.sendDefaults,
    ...(options.modelFallback === undefined ? {} : { modelFallback: options.modelFallback }),
    ...(skills === undefined ? {} : { skills }),
    ...(options.mcpServers === undefined ? {} : { mcpServers: options.mcpServers }),
    ...(options.telemetry === undefined ? {} : { telemetry: { ...options.telemetry } }),
  })
}
