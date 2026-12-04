import {
  AdminRpcError,
  type AdminRpcMethod,
  adminRpcParams,
  adminRpcString,
} from '../admin-rpc/index.js'
import { HostError } from '../host-error.js'
import type { SessionLabels } from '../sessions/session-labels.js'

import { operatorDreamingMethods, type OperatorDreaming } from './dreaming-methods.js'
import { LOG_TAIL_MAX_LIMIT, type LogTail } from './log-tail.js'
import { operatorSettingsMethods, type OperatorSettingsSources } from './settings-methods.js'
import type { UsageTally } from './usage-tally.js'

/** One stored conversation as the operator lists it: its id and when it last changed. */
export interface OperatorSession {
  readonly id: string
  /** Epoch milliseconds of the transcript's last change. */
  readonly modifiedAt: number
}

/** A conversation's reasoning level, as the app's `/think` sets it. */
export interface OperatorSessionThinking {
  /** The levels the app accepts, in order. */
  readonly levels: readonly string[]
  /** The level set for the conversation, or `undefined` for the app's default. */
  get(sessionId: string): string | undefined
  /** Set the level for the conversation's next turn. A level not in `levels` is refused before this is called. */
  set(sessionId: string, level: string): void
}

/** A standing approval: a command the owner chose to let run again without being asked. */
export interface OperatorApproval {
  readonly command: string
  /** ISO 8601, as the grant store records it. */
  readonly grantedAt: string
  /** Epoch milliseconds, when the grant expires at all. */
  readonly expiresAt?: number
}

/** What the console methods read. Each one left out leaves its methods out. */
export interface OperatorConsoleSources extends OperatorSettingsSources {
  /** `logs.tail`. */
  readonly logs?: LogTail
  /** `sessions.usage`. */
  readonly usage?: UsageTally
  /** `sessions.list`: the stored conversations, newest first. */
  readonly sessions?: () => Promise<readonly OperatorSession[]> | readonly OperatorSession[]
  /** With `sessions`: titles and archive flags (`sessions.patch` `{ id, title?, archived? }`). */
  readonly sessionLabels?: SessionLabels
  /** With `sessions`: each conversation's reasoning level (`sessions.patch` `{ id, thinking }`). */
  readonly sessionThinking?: OperatorSessionThinking
  /** `exec.approvals.get` and `exec.approvals.revoke`. `revoke` resolves false for a command it does not hold. */
  readonly approvals?: {
    list(): readonly OperatorApproval[]
    revoke(command: string): boolean | Promise<boolean>
  }
  /** `dreaming.*` and `doctor.memory.dreamDiary`: the app's background memory consolidation. */
  readonly dreaming?: OperatorDreaming
}

const DEFAULT_SESSIONS = 100
const MAX_SESSIONS = 1000

/** `params[key]` as an integer in `[min, max]`, `fallback` when absent; `INVALID_REQUEST` otherwise. */
function integerParam(
  params: Readonly<Record<string, unknown>>,
  key: string,
  bounds: { readonly min: number; readonly max: number; readonly fallback?: number },
): number | undefined {
  const value = params[key]
  if (value === undefined) return bounds.fallback
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < bounds.min ||
    value > bounds.max
  )
    throw new AdminRpcError(
      'INVALID_REQUEST',
      `params.${key} must be an integer from ${bounds.min} to ${bounds.max}`,
    )
  return value
}

/**
 * The admin RPC methods behind an operator console's pages, named as OpenClaw's Gateway names them:
 * `logs.tail` (`{ cursor?, limit? }` → `{ cursor, lines, truncated }`), `sessions.usage` (the
 * in-memory totals), `sessions.list` (`{ limit? }` → `{ count, sessions }`), `exec.approvals.get`
 * and `exec.approvals.revoke` (`{ command }`). Give them to `createAdminRpc` beside the app's own,
 * so they sit behind the same bearer token.
 */
export function operatorConsoleMethods(
  sources: OperatorConsoleSources,
): Readonly<Record<string, AdminRpcMethod>> {
  const methods: Record<string, AdminRpcMethod> = {}
  const { logs, usage, sessions, approvals, sessionLabels, sessionThinking } = sources
  if (logs !== undefined) {
    methods['logs.tail'] = (params) => {
      const given = adminRpcParams(params, ['cursor', 'limit'])
      const cursor = integerParam(given, 'cursor', { min: 0, max: Number.MAX_SAFE_INTEGER })
      const limit = integerParam(given, 'limit', { min: 1, max: LOG_TAIL_MAX_LIMIT })
      try {
        return logs.read({
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
        })
      } catch (error) {
        if (error instanceof HostError)
          throw new AdminRpcError('INVALID_REQUEST', error.message, { cause: error })
        throw error
      }
    }
  }
  if (usage !== undefined) {
    methods['sessions.usage'] = (params) => {
      adminRpcParams(params, [])
      return usage.summary()
    }
  }
  if (sessions !== undefined) {
    methods['sessions.list'] = async (params) => {
      const given = adminRpcParams(params, ['limit', 'includeArchived'])
      const limit =
        integerParam(given, 'limit', { min: 1, max: MAX_SESSIONS, fallback: DEFAULT_SESSIONS }) ??
        DEFAULT_SESSIONS
      if (given.includeArchived !== undefined && typeof given.includeArchived !== 'boolean')
        throw new AdminRpcError('INVALID_REQUEST', 'params.includeArchived must be a boolean')
      const all = (await sessions()).map((session) => describeSession(session, sources))
      const shown =
        given.includeArchived === true ? all : all.filter((session) => session.archived !== true)
      return {
        count: shown.length,
        sessions: shown.slice(0, limit),
        ...(sessionThinking === undefined ? {} : { thinkingLevels: sessionThinking.levels }),
      }
    }
    if (sessionLabels !== undefined || sessionThinking !== undefined)
      methods['sessions.patch'] = async (params) => {
        const given = adminRpcParams(params, ['id', 'title', 'archived', 'thinking'])
        const id = adminRpcString(given, 'id')
        const change = readSessionPatch(given, sources)
        if (!(await sessions()).some((session) => session.id === id))
          throw new AdminRpcError('NOT_FOUND', `no stored session "${id}"`)
        if (change.thinking !== undefined) sessionThinking?.set(id, change.thinking)
        if (change.label !== undefined && sessionLabels !== undefined) {
          try {
            await sessionLabels.label(id, change.label)
          } catch (error) {
            if (error instanceof HostError)
              throw new AdminRpcError('INVALID_REQUEST', error.message, { cause: error })
            throw error
          }
        }
        const updated = (await sessions()).find((session) => session.id === id)
        return { session: updated === undefined ? { id } : describeSession(updated, sources) }
      }
  }
  if (approvals !== undefined) {
    methods['exec.approvals.get'] = (params) => {
      adminRpcParams(params, [])
      return { approvals: approvals.list() }
    }
    methods['exec.approvals.revoke'] = async (params) => {
      const command = adminRpcString(adminRpcParams(params, ['command']), 'command')
      if (!(await approvals.revoke(command)))
        throw new AdminRpcError('NOT_FOUND', 'no standing approval holds that command')
      return { command, revoked: true }
    }
  }
  Object.assign(methods, operatorSettingsMethods(sources))
  if (sources.dreaming !== undefined)
    Object.assign(methods, operatorDreamingMethods(sources.dreaming))
  return methods
}

/** A session with its title, archive flag and reasoning level, when the app keeps them. */
function describeSession(
  session: OperatorSession,
  sources: OperatorConsoleSources,
): OperatorSession & { title?: string; archived?: boolean; thinking?: string } {
  const label = sources.sessionLabels?.get(session.id)
  const thinking = sources.sessionThinking?.get(session.id)
  return {
    ...session,
    ...(label?.title === undefined ? {} : { title: label.title }),
    ...(label?.archived === true ? { archived: true } : {}),
    ...(thinking === undefined ? {} : { thinking }),
  }
}

/** The title and archive change of a `sessions.patch`, checked; undefined when it changes neither. */
function readLabelChange(
  given: Readonly<Record<string, unknown>>,
  sources: OperatorConsoleSources,
): { title?: string | null; archived?: boolean } | undefined {
  const { title, archived } = given
  if (title === undefined && archived === undefined) return undefined
  if (sources.sessionLabels === undefined)
    throw new AdminRpcError('INVALID_REQUEST', 'this app keeps no session titles or archive flags')
  if (title !== undefined && title !== null && typeof title !== 'string')
    throw new AdminRpcError(
      'INVALID_REQUEST',
      'params.title must be a string, or null to remove it',
    )
  if (archived !== undefined && typeof archived !== 'boolean')
    throw new AdminRpcError('INVALID_REQUEST', 'params.archived must be a boolean')
  return {
    ...(title === undefined ? {} : { title }),
    ...(archived === undefined ? {} : { archived }),
  }
}

/** The reasoning level of a `sessions.patch`, one of the app's levels; undefined when it sets none. */
function readThinking(thinking: unknown, sources: OperatorConsoleSources): string | undefined {
  if (thinking === undefined) return undefined
  const levels = sources.sessionThinking?.levels
  if (levels === undefined)
    throw new AdminRpcError('INVALID_REQUEST', 'this app keeps no per-session reasoning level')
  if (typeof thinking !== 'string' || !levels.includes(thinking))
    throw new AdminRpcError(
      'INVALID_REQUEST',
      `params.thinking must be one of ${levels.join(', ')}`,
    )
  return thinking
}

/** The label change and the level of a `sessions.patch`, each checked; at least one is required. */
function readSessionPatch(
  given: Readonly<Record<string, unknown>>,
  sources: OperatorConsoleSources,
): {
  label?: { title?: string | null; archived?: boolean }
  thinking?: string
} {
  const label = readLabelChange(given, sources)
  const thinking = readThinking(given.thinking, sources)
  if (label === undefined && thinking === undefined)
    throw new AdminRpcError('INVALID_REQUEST', 'give at least one of title, archived and thinking')
  return {
    ...(label === undefined ? {} : { label }),
    ...(thinking === undefined ? {} : { thinking }),
  }
}
