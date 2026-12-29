import {
  type AgentDefinition,
  type AgentSource,
  type AgentSourceRun,
  compileAgentDefinition,
  defineAgentSource,
} from 'loopzero-agents'
import { z } from 'zod'

import {
  type AgentConfig,
  agentConfigSchema,
  type AgentRunContext,
  systemPromptFor,
} from './config.js'
import {
  AgentConfigError,
  AgentConflictError,
  AgentNotActiveError,
  AgentNotFoundError,
} from './errors.js'
import { type AgentStorage, type AgentVersion, type StoredAgent } from './storage.js'

export interface AgentStoreOptions {
  readonly storage: AgentStorage
  /**
   * The agent in code that every stored one starts from. Its tools are the ones a stored agent may
   * have, with their approvals; its guardrails, hooks and everything else apply to all of them. Its
   * `system`, when set, is read before the stored instructions and cannot be edited away.
   */
  readonly base: AgentDefinition
  /**
   * The models a stored agent may name, or `any`, for an app whose owner pays for whatever they pick.
   * Absent, it cannot name one and uses the base agent's.
   */
  readonly models?: readonly string[] | 'any'
  /** Ceiling of the composed system prompt, in characters. Default 100000. */
  readonly maxInstructionChars?: number
  /** Told when a block was cut to fit the ceiling. Default `console.warn`. */
  readonly onWarn?: (message: string) => void
}

export interface AgentChange {
  readonly config: AgentConfig
  readonly author?: string
  readonly note?: string
}

export interface ResolveAgentOptions {
  /** `active`, the default, is what runs get. `draft` is the latest version, active or not. */
  readonly status?: 'active' | 'draft'
  /** What the conditions of the instruction blocks are checked against. */
  readonly context?: AgentRunContext
}

export interface StoredAgentSourceOptions {
  /** The context of a run, from its conversation and its caller. */
  readonly context?: (run: AgentSourceRun) => AgentRunContext | Promise<AgentRunContext>
}

/** Agents that are edited while the app runs. */
export interface AgentStore {
  /** What a configuration may name. */
  readonly offers: { readonly tools: readonly string[]; readonly models: readonly string[] | 'any' }
  /** Save a new agent as version 1. Nothing is active until {@link AgentStore.activate}. */
  create(agent: AgentChange & { readonly id: string }): Promise<AgentVersion>
  /**
   * Save the next version, without activating it. Pass `basedOn`, the version the change started from,
   * to be refused with an `AgentConflictError` when somebody saved another one meanwhile.
   */
  update(id: string, change: AgentChange & { readonly basedOn?: number }): Promise<AgentVersion>
  list(): Promise<StoredAgent[]>
  get(id: string): Promise<StoredAgent>
  /** The latest first. */
  listVersions(id: string): Promise<AgentVersion[]>
  /** Serve this version from the next run on. An earlier one is a rollback. */
  activate(id: string, version: number): Promise<StoredAgent>
  /** Forget the agent and its versions. Its id is free again. */
  remove(id: string): Promise<void>
  /** The definition to run. */
  resolve(id: string, options?: ResolveAgentOptions): Promise<AgentDefinition>
  /** What a file in `agents/` exports to serve the active version, looked up for each run. */
  agent(id: string, options?: StoredAgentSourceOptions): AgentSource
}

const AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const DEFAULT_MAX_CHARS = 100_000

const warnOnConsole = (message: string): void => {
  console.warn(`[loopzero-agent-store] ${message}`)
}

export function defineAgentStore(options: AgentStoreOptions): AgentStore {
  const { storage, base, onWarn = warnOnConsole } = options
  const maxChars = options.maxInstructionChars ?? DEFAULT_MAX_CHARS
  const offers = {
    tools: (base.tools ?? []).map((tool) => tool.name),
    models: options.models ?? [],
  }

  const build = (config: AgentConfig, context: AgentRunContext): AgentDefinition => {
    const tools = (base.tools ?? []).filter(({ name }) => config.tools?.includes(name) ?? true)
    const kept = new Set(tools.map(({ name }) => name))
    const approvals = Object.entries(base.approvals ?? {}).filter(
      ([name]) => kept.has(name) || !offers.tools.includes(name),
    )
    return {
      ...base,
      system: systemPromptFor(config, { fixed: base.system, context, maxChars, onWarn }),
      tools,
      ...(base.approvals === undefined ? {} : { approvals: Object.fromEntries(approvals) }),
      ...(config.model === undefined ? {} : { model: config.model }),
      ...(config.maxIterations === undefined ? {} : { maxIterations: config.maxIterations }),
    }
  }

  /** Refuses what a run would refuse later, while the person who wrote it is still there. */
  const checked = (input: AgentConfig): AgentConfig => {
    const parsed = agentConfigSchema.safeParse(input)
    if (!parsed.success) throw new AgentConfigError(z.prettifyError(parsed.error))
    const config = parsed.data
    const unknown = (config.tools ?? []).filter((name) => !offers.tools.includes(name))
    if (unknown.length > 0) {
      throw new AgentConfigError(
        `Unknown tool ${unknown.join(', ')}. The base agent has: ${offers.tools.join(', ') || 'none'}.`,
      )
    }
    const { models } = offers
    if (config.model !== undefined && models !== 'any' && !models.includes(config.model)) {
      throw new AgentConfigError(
        `The model ${config.model} is not offered. The store offers: ${models.join(', ') || 'none'}.`,
      )
    }
    compileAgentDefinition(build(config, {}))
    return config
  }

  const versionOf = (agentId: string, { config, author, note }: AgentChange) => ({
    agentId,
    config: checked(config),
    ...(author === undefined ? {} : { author }),
    ...(note === undefined ? {} : { note }),
    createdAt: Date.now(),
  })

  const get = async (id: string): Promise<StoredAgent> => {
    const agent = await storage.getAgent(id)
    if (agent === undefined) throw new AgentNotFoundError(id)
    return agent
  }

  const resolve: AgentStore['resolve'] = async (id, { status = 'active', context = {} } = {}) => {
    const found = await storage.getVersion(id, status === 'active' ? 'active' : 'latest')
    if (found !== undefined) return build(found.config, context)
    await get(id)
    throw new AgentNotActiveError(id)
  }

  return {
    offers,
    async create({ id, ...change }) {
      if (!AGENT_ID.test(id)) {
        throw new AgentConfigError(
          'An agent id has up to 64 lowercase letters, digits, "-" and "_", and starts with a letter or a digit.',
        )
      }
      const version = await storage.insertAgent(versionOf(id, change))
      if (version === undefined) {
        throw new AgentConflictError(`There is already an agent "${id}".`, id)
      }
      return version
    },
    async update(id, { basedOn, ...change }) {
      const version = await storage.appendVersion(versionOf(id, change), basedOn)
      if (version !== undefined) return version
      const { latestVersion } = await get(id)
      throw new AgentConflictError(
        `Version ${String(latestVersion)} of "${id}" was saved after version ${String(basedOn)}.`,
        id,
      )
    },
    list: () => storage.listAgents(),
    get,
    async listVersions(id) {
      await get(id)
      return await storage.listVersions(id)
    },
    async activate(id, version) {
      const agent = await storage.setActive(id, version)
      if (agent !== undefined) return agent
      await get(id)
      throw new AgentNotFoundError(id, version)
    },
    async remove(id) {
      if (!(await storage.deleteAgent(id))) throw new AgentNotFoundError(id)
    },
    resolve,
    agent: (id, { context } = {}) =>
      defineAgentSource(async (run) => await resolve(id, { context: await context?.(run) })),
  }
}
