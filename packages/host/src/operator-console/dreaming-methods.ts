import {
  AdminRpcError,
  type AdminRpcMethod,
  adminRpcParams,
  adminRpcString,
} from '../admin-rpc/index.js'

/**
 * The background memory consolidation an app runs, as the operator console drives it. The shape
 * of `loopzero-agents/dreaming`'s `Dreaming`, kept structural so this package does not depend on
 * that one: an app passes its dreaming as it is.
 */
export interface OperatorDreaming {
  status(): Promise<object>
  run(options: { readonly dryRun?: boolean; readonly trigger?: 'manual' }): Promise<object>
  undo(runId?: string): Promise<object>
  setEnabled(enabled: boolean): Promise<object>
  diary(limit?: number): readonly { readonly runId: string; readonly text: string }[]
}

const DEFAULT_DIARY = 20
const MAX_DIARY = 200

/** A refusal the dreaming threw (`DREAMING_*`), as the admin RPC answers it; anything else goes up. */
function refusal(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'DREAMING_BUSY') throw new AdminRpcError('UNAVAILABLE', message, { cause: error })
  if (code === 'DREAMING_RUN_NOT_FOUND' || code === 'DREAMING_NOTHING_TO_UNDO')
    throw new AdminRpcError('NOT_FOUND', message, { cause: error })
  throw error
}

/**
 * The dreaming methods: `dreaming.status`, `dreaming.run` (`{ dryRun? }` → `{ report }`, a dry run
 * writes nothing), `dreaming.undo` (`{ runId? }`, the newest undoable run by default),
 * `dreaming.setEnabled` (`{ enabled }`) and `doctor.memory.dreamDiary` (`{ limit? }`, OpenClaw's
 * name for the diary read). A run already in progress answers `UNAVAILABLE`; an unknown or
 * empty run to undo, `NOT_FOUND`.
 */
export function operatorDreamingMethods(
  dreaming: OperatorDreaming,
): Readonly<Record<string, AdminRpcMethod>> {
  return {
    'dreaming.status': async (params) => {
      adminRpcParams(params, [])
      return dreaming.status()
    },
    'dreaming.run': async (params) => {
      const given = adminRpcParams(params, ['dryRun'])
      if (given.dryRun !== undefined && typeof given.dryRun !== 'boolean')
        throw new AdminRpcError('INVALID_REQUEST', 'params.dryRun must be a boolean')
      try {
        return { report: await dreaming.run({ dryRun: given.dryRun === true, trigger: 'manual' }) }
      } catch (error) {
        return refusal(error)
      }
    },
    'dreaming.undo': async (params) => {
      const given = adminRpcParams(params, ['runId'])
      const runId = given.runId === undefined ? undefined : adminRpcString(given, 'runId')
      try {
        return await dreaming.undo(runId)
      } catch (error) {
        return refusal(error)
      }
    },
    'dreaming.setEnabled': async (params) => {
      const given = adminRpcParams(params, ['enabled'])
      if (typeof given.enabled !== 'boolean')
        throw new AdminRpcError('INVALID_REQUEST', 'params.enabled must be a boolean')
      return dreaming.setEnabled(given.enabled)
    },
    'doctor.memory.dreamDiary': (params) => {
      const given = adminRpcParams(params, ['limit'])
      const limit = given.limit ?? DEFAULT_DIARY
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_DIARY)
        throw new AdminRpcError(
          'INVALID_REQUEST',
          `params.limit must be an integer from 1 to ${String(MAX_DIARY)}`,
        )
      const entries = dreaming.diary(limit)
      return { found: entries.length > 0, entries }
    },
  }
}
