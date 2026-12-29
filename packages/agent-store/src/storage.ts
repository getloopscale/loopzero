import type { AgentConfig } from './config.js'

export interface StoredAgent {
  readonly id: string
  /** The version runs get, or `null` before the first activation. */
  readonly activeVersion: number | null
  readonly latestVersion: number
  /** Milliseconds since the epoch. */
  readonly createdAt: number
}

/** One saved configuration. A version never changes after it is saved. */
export interface AgentVersion {
  readonly agentId: string
  /** 1, 2, 3 and so on. */
  readonly version: number
  readonly config: AgentConfig
  /** Who saved it. */
  readonly author?: string
  /** Why. */
  readonly note?: string
  readonly createdAt: number
}

export type NewAgentVersion = Omit<AgentVersion, 'version'>

/** Where agents and their versions are kept. Each method takes effect whole or not at all. */
export interface AgentStorage {
  /** Save version 1 of an agent that does not exist; `undefined` when it does. */
  insertAgent(version: NewAgentVersion): Promise<AgentVersion | undefined>
  /**
   * Save the next version. `undefined` when there is no such agent, or when `basedOn` is given and is
   * not its latest version.
   */
  appendVersion(version: NewAgentVersion, basedOn?: number): Promise<AgentVersion | undefined>
  /** Make a version that exists the active one; `undefined` when it does not exist. */
  setActive(agentId: string, version: number): Promise<StoredAgent | undefined>
  getAgent(agentId: string): Promise<StoredAgent | undefined>
  /** By id. */
  listAgents(): Promise<StoredAgent[]>
  /** The active version, the latest one or a numbered one. */
  getVersion(
    agentId: string,
    which: 'active' | 'latest' | number,
  ): Promise<AgentVersion | undefined>
  /** The latest first. */
  listVersions(agentId: string): Promise<AgentVersion[]>
  /** Forget an agent and its versions. `false` when there is no such agent. */
  deleteAgent(agentId: string): Promise<boolean>
}

interface Entry {
  agent: StoredAgent
  readonly versions: AgentVersion[]
}

/** Agents in this process's memory: lost on a restart, and unknown to another instance. */
export function createInMemoryAgentStorage(): AgentStorage {
  const entries = new Map<string, Entry>()

  const save = (entry: Entry, added: NewAgentVersion): AgentVersion => {
    const version = { ...structuredClone(added), version: entry.versions.length + 1 }
    entry.versions.push(version)
    entry.agent = { ...entry.agent, latestVersion: version.version }
    return version
  }
  const numberOf = ({ agent }: Entry, which: 'active' | 'latest' | number): number | null => {
    if (typeof which === 'number') return which
    return which === 'active' ? agent.activeVersion : agent.latestVersion
  }

  return {
    insertAgent: (added) => {
      const { agentId: id, createdAt } = added
      if (entries.has(id)) return Promise.resolve(undefined)
      const agent = { id, activeVersion: null, latestVersion: 0, createdAt }
      const entry: Entry = { agent, versions: [] }
      entries.set(id, entry)
      return Promise.resolve(save(entry, added))
    },
    appendVersion: (added, basedOn) => {
      const entry = entries.get(added.agentId)
      const stale = basedOn !== undefined && entry?.agent.latestVersion !== basedOn
      return Promise.resolve(entry === undefined || stale ? undefined : save(entry, added))
    },
    setActive: (agentId, version) => {
      const entry = entries.get(agentId)
      if (entry?.versions[version - 1] === undefined) return Promise.resolve(undefined)
      entry.agent = { ...entry.agent, activeVersion: version }
      return Promise.resolve(entry.agent)
    },
    getAgent: (agentId) => Promise.resolve(entries.get(agentId)?.agent),
    listAgents: () =>
      Promise.resolve(
        [...entries.values()].map(({ agent }) => agent).sort((a, b) => (a.id < b.id ? -1 : 1)),
      ),
    getVersion: (agentId, which) => {
      const entry = entries.get(agentId)
      const number = entry && numberOf(entry, which)
      return Promise.resolve(number ? entry.versions[number - 1] : undefined)
    },
    listVersions: (agentId) =>
      Promise.resolve((entries.get(agentId)?.versions ?? []).slice().reverse()),
    deleteAgent: (agentId) => Promise.resolve(entries.delete(agentId)),
  }
}
