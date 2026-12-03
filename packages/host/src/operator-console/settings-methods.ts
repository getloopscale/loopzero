import {
  AdminRpcError,
  type AdminRpcMethod,
  adminRpcParams,
  adminRpcString,
} from '../admin-rpc/index.js'
import { HostError } from '../host-error.js'

/** One setting as the console shows it. A secret's value never leaves the app: only whether it is set. */
export interface OperatorConfigEntry {
  readonly key: string
  /** The value; always absent for a secret, and absent when the setting is unset. */
  readonly value?: string
  readonly secret: boolean
  readonly set: boolean
  /** `live`: `config.set` applies it to the running app. `restart`: it takes effect on the next start only. */
  readonly applies: 'live' | 'restart'
  /** The chat platform the setting configures, so the console can group a channel's settings. */
  readonly channel?: string
}

/** The app's effective settings and the one way it changes a live one. */
export interface OperatorConfig {
  read():
    | { readonly file?: string; readonly entries: readonly OperatorConfigEntry[] }
    | Promise<{ readonly file?: string; readonly entries: readonly OperatorConfigEntry[] }>
  /**
   * Apply a `live`, non-secret setting now (`null` unsets it) and keep it where the app keeps its
   * settings. Only called for a key `read` lists as live and not secret. A value the app refuses
   * throws a {@link HostError}, and nothing is applied.
   */
  set(key: string, value: string | null): Promise<void>
}

/** A model provider and whether the app holds a credential for it. Never the credential itself. */
export interface OperatorProvider {
  readonly name: string
  readonly credential: 'present' | 'missing'
  /** A subscription login, when the provider has one: its state and, for OAuth, when it expires (epoch ms). */
  readonly login?: { readonly state: string; readonly expiresAt?: number }
}

/** The routes the app runs on and the models it suggests. */
export interface OperatorModels {
  readonly active: string | null
  readonly fallbacks: readonly string[]
  readonly catalog: readonly {
    readonly id: string
    readonly label: string
    readonly note?: string
  }[]
  readonly providers: readonly OperatorProvider[]
}

/** A skill, a plugin or an MCP server, and whether it can be used now. */
export interface OperatorExtension {
  readonly name: string
  /** Where it comes from: `bundled`, `workspace`, `user`, a plugin directory, an MCP transport. */
  readonly source: string
  readonly state: 'ready' | 'unavailable' | 'configured'
  readonly description?: string
  /** What keeps it from being ready (a missing binary or variable). */
  readonly missing?: readonly string[]
}

export interface OperatorExtensions {
  readonly skills: readonly OperatorExtension[]
  readonly plugins: readonly OperatorExtension[]
  readonly mcpServers: readonly OperatorExtension[]
}

/** What is installed and what the update channel offers. */
export interface OperatorUpdate {
  readonly version: string
  readonly commit?: string
  readonly channel?: string
  /** The commit the channel's branch points at, when it could be read. */
  readonly availableCommit?: string
  /** Why the available commit could not be read. */
  readonly availableError?: string
  /** The command that updates this install. */
  readonly command: string
}

/** A memory backend's state, as plain fields. */
export interface OperatorMemory {
  readonly enabled: boolean
  readonly backend?: string
  readonly detail?: Readonly<Record<string, string | number | boolean>>
}

/** A chat platform's login code, as text for the console to draw in a monospace block. */
export interface OperatorLoginCode {
  readonly text: string
  /** Epoch ms the code was issued. */
  readonly issuedAt: number
}

/** One decision of the app's approval gate. */
export interface OperatorApprovalDecision {
  /** ISO 8601. */
  readonly at: string
  readonly tool: string
  readonly command?: string
  readonly allowed: boolean
  readonly decidedBy: string
  readonly reason: string
}

/** The settings, models, extensions, update, memory, login and approval sources. Each one left out leaves its methods out. */
export interface OperatorSettingsSources {
  /** `config.get`, `config.set` and `secrets.list`. */
  readonly config?: OperatorConfig
  /** `models.list`. */
  readonly models?: () => OperatorModels | Promise<OperatorModels>
  /** `extensions.list`. */
  readonly extensions?: () => OperatorExtensions | Promise<OperatorExtensions>
  /** `update.status`. */
  readonly update?: () => OperatorUpdate | Promise<OperatorUpdate>
  /** `memory.status`. */
  readonly memory?: () => OperatorMemory | Promise<OperatorMemory>
  /** `channels.login.code`: the latest login code of a channel that pairs by scanning one. */
  readonly loginCodes?: {
    readonly channels: readonly string[]
    latest(channel: string): OperatorLoginCode | undefined
  }
  /** `exec.approvals.history`: the gate's decisions, newest first. */
  readonly approvalHistory?: () =>
    | readonly OperatorApprovalDecision[]
    | Promise<readonly OperatorApprovalDecision[]>
}

const DEFAULT_HISTORY = 100
const MAX_HISTORY = 1000

/** The entries with every secret's value taken out, whatever the source handed over. */
function withoutSecrets(entries: readonly OperatorConfigEntry[]): OperatorConfigEntry[] {
  return entries.map((entry) => {
    if (!entry.secret) return entry
    const { value: _value, ...rest } = entry
    return rest
  })
}

/**
 * The admin RPC methods behind the console's settings pages: `config.get`, `config.set`
 * (`{ key, value }`, live settings only), `secrets.list` (names and presence), `models.list`,
 * `extensions.list`, `update.status`, `memory.status`, `channels.login.code` (`{ channel }`) and
 * `exec.approvals.history` (`{ limit? }`).
 */
export function operatorSettingsMethods(
  sources: OperatorSettingsSources,
): Readonly<Record<string, AdminRpcMethod>> {
  const methods: Record<string, AdminRpcMethod> = {}
  const { config, models, extensions, update, memory, loginCodes, approvalHistory } = sources
  const noParams = (params: unknown): void => {
    adminRpcParams(params, [])
  }
  if (config !== undefined) {
    methods['config.get'] = async (params) => {
      noParams(params)
      const read = await config.read()
      return {
        ...(read.file === undefined ? {} : { file: read.file }),
        entries: withoutSecrets(read.entries),
      }
    }
    methods['config.set'] = async (params) => {
      const given = adminRpcParams(params, ['key', 'value'])
      const key = adminRpcString(given, 'key')
      const value = given.value
      if (value !== null && typeof value !== 'string')
        throw new AdminRpcError(
          'INVALID_REQUEST',
          'params.value must be a string, or null to unset',
        )
      const entry = (await config.read()).entries.find((candidate) => candidate.key === key)
      if (entry === undefined) throw new AdminRpcError('NOT_FOUND', `no setting "${key}"`)
      if (entry.secret)
        throw new AdminRpcError(
          'INVALID_REQUEST',
          `${key} is a secret; change it in the config file or the environment`,
        )
      if (entry.applies !== 'live')
        throw new AdminRpcError(
          'INVALID_REQUEST',
          `${key} takes effect only on a restart; change it in the config file and restart`,
        )
      try {
        await config.set(key, value)
      } catch (error) {
        if (error instanceof HostError)
          throw new AdminRpcError('INVALID_REQUEST', error.message, { cause: error })
        throw error
      }
      const after = (await config.read()).entries.find((candidate) => candidate.key === key)
      return {
        key,
        applied: 'live',
        entry: after === undefined ? null : withoutSecrets([after])[0],
      }
    }
    methods['secrets.list'] = async (params) => {
      noParams(params)
      const read = await config.read()
      return {
        secrets: read.entries
          .filter((entry) => entry.secret)
          .map((entry) => ({ name: entry.key, present: entry.set })),
      }
    }
  }
  if (models !== undefined)
    methods['models.list'] = async (params) => {
      noParams(params)
      return await models()
    }
  if (extensions !== undefined)
    methods['extensions.list'] = async (params) => {
      noParams(params)
      return await extensions()
    }
  if (update !== undefined)
    methods['update.status'] = async (params) => {
      noParams(params)
      return await update()
    }
  if (memory !== undefined)
    methods['memory.status'] = async (params) => {
      noParams(params)
      return await memory()
    }
  if (loginCodes !== undefined) {
    methods['channels.login.code'] = (params) => {
      const channel = adminRpcString(adminRpcParams(params, ['channel']), 'channel')
      if (!loginCodes.channels.includes(channel))
        throw new AdminRpcError('NOT_FOUND', `no channel "${channel}" logs in with a code`)
      const code = loginCodes.latest(channel)
      return { channel, code: code ?? null }
    }
  }
  if (approvalHistory !== undefined) {
    methods['exec.approvals.history'] = async (params) => {
      const given = adminRpcParams(params, ['limit'])
      const limit = given.limit ?? DEFAULT_HISTORY
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY)
        throw new AdminRpcError(
          'INVALID_REQUEST',
          `params.limit must be an integer from 1 to ${String(MAX_HISTORY)}`,
        )
      const all = await approvalHistory()
      return { count: all.length, decisions: all.slice(0, limit) }
    }
  }
  return methods
}
