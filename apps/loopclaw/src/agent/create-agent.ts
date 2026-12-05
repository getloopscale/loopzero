import { Agent, listWorkspacePlugins } from 'loopzero-sdk'
import type {
  CustomTool,
  HookApprovalGate,
  MemorySettings,
  McpServerConfig,
  ModelSelection,
  Plugin,
  SDKAgent,
  SkillSearchSettings,
  ToolSearchSettings,
} from 'loopzero-sdk'
import { sdkCredentialOptions, type ModelKeyPool } from 'loopzero-agents/auth'
import { readThinkingLevel, withThinkingParam, type ThinkingLevel } from 'loopzero-agents/presets'
import { createLegacySkillBinaries, createSkillLayers, type SkillLayerSettings } from 'loopzero-agents/skills'
import type { ExtensionSwitches } from 'loopzero-host/operator-console'

import { custodianSkills } from '../skills/custodian.js'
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

/** The `SkillsSettings` fields LoopClaw sets: the framework's skill layers, and skill search when it is on. */
export type LoopClawSkills = SkillLayerSettings & { readonly search?: SkillSearchSettings }

/**
 * One adapter for the process, so the old `requires:` key is warned once per file however many agents
 * read it. An unreadable skill file is withheld from the agent and reported here with its error.
 */
const legacySkills = createLegacySkillBinaries({
  onWarning: (warning) => {
    process.stderr.write(`[loopclaw] ${warning.message}\n`)
  },
})

/** The thinking levels `LOOPCLAW_THINKING` accepts (OC-48): the framework's. */
export { THINKING_LEVELS, type ThinkingLevel } from 'loopzero-agents/presets'

/** The level `LOOPCLAW_THINKING` names; unset or blank is `undefined`, anything else is refused (`ThinkingLevelError`). */
export function parseThinkingLevel(value: string | undefined): ThinkingLevel | undefined {
  return readThinkingLevel(value, 'LOOPCLAW_THINKING')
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
  readonly keyPool?: ModelKeyPool
  /**
   * Only with a plugin workspace and the runtime switch (OC-153): the installed plugins the operator
   * switched off, asked when the agent is created, so `createLoopClawAgent` hands the SDK the others
   * by name and a switched-off plugin's code is never imported.
   */
  readonly disabledPlugins?: () => ReadonlySet<string>
  /** `LOOPCLAW_TOOL_SEARCH` (OC-145), handed to the SDK as is; absent declares every tool on every request. */
  readonly toolSearch?: ToolSearchSettings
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
  readonly keyPool?: ModelKeyPool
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
  /**
   * The runtime switch for skills, plugins and MCP servers (OC-153). A switched-off skill is left out
   * of every turn resolved after the switch, a switched-off MCP server out of every agent built after
   * it, and a switched-off plugin is not loaded by one. Absent switches nothing off.
   */
  readonly extensionSwitches?: ExtensionSwitches
  /** `LOOPCLAW_TOOL_SEARCH` (OC-145): the custom and MCP tools wait behind `tool_search`; absent declares them all. */
  readonly toolSearch?: ToolSearchSettings
  /** `LOOPCLAW_SKILL_SEARCH` (OC-139): the skills wait behind `skill_search` and `skill_read`; absent lists them all. */
  readonly skillSearch?: SkillSearchSettings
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
    ...(input.toolSearch === undefined ? {} : { toolSearch: input.toolSearch }),
  }
  const withTools: LoopClawAgentOptions<Model> = input.toolOptions === undefined ? base : withToolOptions(base, input.toolOptions)
  // `bundledDirs` rather than `skillsDir`: the SDK reads `skillsDir` only with the `project` setting
  // source, which would also load project hooks. It takes the first skill of a name, so workspace first.
  const custodian = input.custodian === true ? custodianSkills() : []
  const imported = input.imported?.setup.skills ?? []
  const switches = input.extensionSwitches
  const layers = createSkillLayers({
    roots: explicitSkillRoots(input),
    // Asked at every resolution, so a skill switched off mid-session leaves that session's next turn.
    ...(switches === undefined
      ? {}
      : { disabled: () => switches.disabled('skills'), disabledPlugins: () => switches.disabled('plugins') }),
    // With the `project` source on, the project roots and plugin skill folders follow ours.
    ...(projectSourceOn(input) ? { project: input.pluginWorkspace === undefined ? {} : { cwd: input.pluginWorkspace } } : {}),
    // A later list wins a name; a skill folder's skill beats all of them.
    inline: [imported, custodian, bundledSkills()],
    legacy: legacySkills,
  })
  // Skill search rides on every resolution, so a refreshed list keeps it (OC-139).
  const searched = (settings: SkillLayerSettings): LoopClawSkills =>
    input.skillSearch === undefined ? settings : { ...settings, search: input.skillSearch }
  const withSkills: LoopClawAgentOptions<Model> = {
    ...withTools,
    skills: searched(layers.settings),
    // Roots are listed again each turn: a plugin skill folder added mid-session is found (OC-72).
    skillsRefresh: async () => searched(await layers.resolve()),
  }
  const importedOptions = withoutDisabledServers(
    input.imported === undefined ? withSkills : withImport(withSkills, input.imported),
    input,
  )
  // Every agent gets `skill_read`, so the model can read a body the prompt block lists by name only;
  // it serves only what the model is offered, from the same layers, re-read on every call.
  const skilled = withProviders(importedOptions, input.providers)
  const withRead = { ...skilled, tools: [...(skilled.tools ?? []), layers.skillRead()] }
  const suffix = input.toolOptions?.systemPromptSuffix
  return suffix === undefined || suffix === '' ? withRead : { ...withRead, systemPrompt: `${withRead.systemPrompt}\n\n${suffix}` }
}

/**
 * `options` without the MCP servers the operator switched off, and with the switched-off plugins to
 * leave out when the agent loads a plugin workspace (OC-153). An agent is built per `/control` turn, so
 * the next turn reads the switch.
 */
function withoutDisabledServers<Model extends string | ModelSelection>(
  options: LoopClawAgentOptions<Model>,
  input: LoopClawAgentInput<Model>,
): LoopClawAgentOptions<Model> {
  const switches = input.extensionSwitches
  if (switches === undefined) return options
  const withPlugins = input.pluginWorkspace === undefined ? options : { ...options, disabledPlugins: () => switches.disabled('plugins') }
  if (options.mcpServers === undefined) return withPlugins
  const off = switches.disabled('mcpServers')
  const kept = Object.fromEntries(Object.entries(options.mcpServers).filter(([name]) => !off.has(name)))
  return { ...withPlugins, mcpServers: kept }
}

/**
 * The SDK's `plugins` for an agent that loads a plugin workspace with some plugins switched off: the
 * installed plugins it keeps, by manifest name (the SDK loads no other from the workspace), beside the
 * code plugins. `undefined` when nothing is switched off, so the SDK loads every installed plugin.
 */
async function pluginSettingsOf(
  options: LoopClawAgentOptions<string | ModelSelection>,
): Promise<{ enabled: string[]; code: Plugin[] } | undefined> {
  const off = options.disabledPlugins?.()
  const cwd = options.local.cwd
  if (off === undefined || off.size === 0 || cwd === undefined || options.local.settingSources?.includes('plugins') !== true) return undefined
  const installed = await listWorkspacePlugins(cwd)
  return { enabled: installed.map((plugin) => plugin.name).filter((name) => !off.has(name)), code: [...(options.plugins ?? [])] }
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
 * The options as the SDK takes them: the skill resolver under `skills`, the credential in the SDK's
 * shape (`sdkCredentialOptions`), and the thinking level inside the model selection
 * (`withThinkingParam`) instead of under a key of its own, which the SDK does not read.
 * Every place that hands LoopClaw's options to `Agent.create` or `Agent.getOrCreate` goes through
 * this, so a level set by `LOOPCLAW_THINKING` or `/think` reaches the provider on every surface.
 */
export function toSdkAgentOptions<T extends { model?: unknown; skills?: unknown; thinking?: unknown; keyPool?: unknown }>(
  options: T,
): Omit<T, 'skillsRefresh' | 'thinking' | 'keyPool' | 'disabledPlugins'> {
  // `disabledPlugins` is LoopClaw's own; only `createLoopClawAgent`, the one path with a plugin workspace, reads it.
  const { thinking, keyPool, disabledPlugins: _disabledPlugins, ...withKey } = withSdkSkills(options) as Omit<T, 'skillsRefresh'> & {
    thinking?: ThinkingLevel
    keyPool?: LoopClawAgentOptions['keyPool']
    apiKey?: string
    disabledPlugins?: unknown
  }
  const { apiKey, ...withoutKey } = withKey
  const rest = { ...withoutKey, ...sdkCredentialOptions(apiKey, keyPool) }
  const model = (rest as { model?: string | ModelSelection }).model
  return (model === undefined ? rest : { ...rest, model: withThinkingParam(model, thinking) }) as unknown as Omit<
    T,
    'skillsRefresh' | 'thinking' | 'keyPool' | 'disabledPlugins'
  >
}

/** Create the agent those options describe, through the SDK. */
export async function createLoopClawAgent<Model extends string | ModelSelection>(
  options: LoopClawAgentOptions<Model>,
): Promise<SDKAgent> {
  const skills = options.skillsRefresh === undefined ? options.skills : await options.skillsRefresh()
  const pluginSettings = await pluginSettingsOf(options)
  const plugins = pluginSettings ?? options.plugins
  return Agent.create({
    model: withThinkingParam(options.model, options.thinking),
    ...sdkCredentialOptions(options.apiKey, options.keyPool),
    withheldBuiltinTools: [...options.withheldBuiltinTools],
    memory: options.memory,
    local: options.local,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(plugins === undefined ? {} : { plugins }),
    systemPrompt: options.systemPrompt,
    sendDefaults: options.sendDefaults,
    ...(options.modelFallback === undefined ? {} : { modelFallback: options.modelFallback }),
    ...(skills === undefined ? {} : { skills }),
    ...(options.mcpServers === undefined ? {} : { mcpServers: options.mcpServers }),
    ...(options.telemetry === undefined ? {} : { telemetry: { ...options.telemetry } }),
    ...(options.toolSearch === undefined ? {} : { toolSearch: options.toolSearch }),
  })
}
