import type { DevicePairing } from 'loopzero-agents/control'
import type { Scheduler } from 'loopzero-agents/tools'
import type { PlatformName } from 'loopzero-gateway'
import {
  AdminRpcError,
  adminRpcParams,
  adminRpcString,
  createAdminRpc,
  type AdminRpcMethod,
} from 'loopzero-host/admin-rpc'

import { listClaws } from '../routing/claws.js'
import { LoopClawConfigError } from './errors.js'
import type { PartialHandler } from './http-dispatch.js'

/** The path OpenClaw's admin HTTP RPC plugin serves, kept so its callers work unchanged (OC-160). */
export const ADMIN_RPC_PATH = '/api/v1/admin/rpc'

type Env = Readonly<Record<string, string | undefined>>

/**
 * `LOOPCLAW_ADMIN_RPC=on` turns the endpoint on; off by default, as OpenClaw's plugin is. It needs
 * `LOOPCLAW_CONTROL_TOKEN`, its only credential.
 */
export function readAdminRpcSetting(env: Env): boolean {
  const variable = 'LOOPCLAW_ADMIN_RPC'
  const value = env[variable]?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return false
  if (value !== 'on') throw new LoopClawConfigError(`${variable} must be "on" or "off"`, { variable })
  if ((env.LOOPCLAW_CONTROL_TOKEN ?? '') === '')
    throw new LoopClawConfigError(`${variable}=on needs LOOPCLAW_CONTROL_TOKEN, the endpoint's credential`, {
      variable: 'LOOPCLAW_CONTROL_TOKEN',
    })
  return true
}

/** What the methods read, each a getter: the loop and the scheduler exist only once the start has run. */
export interface AdminRpcDeps {
  readonly env: Env
  readonly model: string | undefined
  /** The configured chat platforms, in start order. */
  readonly platforms: readonly string[]
  readonly channels: () => {
    readonly started: ReadonlyMap<PlatformName, unknown>
    readonly failed: readonly PlatformName[]
  }
  readonly scheduler: () => Scheduler | undefined
  readonly devices: DevicePairing | undefined
  readonly startedAt: number
  readonly now?: () => number
}

/** The job named by `id` (or OpenClaw's legacy `jobId`), or NOT_FOUND. */
function jobIdOf(params: unknown): string {
  const given = adminRpcParams(params, ['id', 'jobId'])
  return adminRpcString(given.id === undefined ? { id: given.jobId } : given, 'id')
}

function requireScheduler(deps: AdminRpcDeps): Scheduler {
  const scheduler = deps.scheduler()
  if (scheduler === undefined) throw new AdminRpcError('UNAVAILABLE', 'the scheduler has not started yet')
  return scheduler
}

function channelStates(deps: AdminRpcDeps): { readonly platform: string; readonly state: string }[] {
  const { started, failed } = deps.channels()
  const names = [...new Set([...deps.platforms, ...started.keys()])]
  return names.map((platform) => ({
    platform,
    state: started.has(platform as PlatformName)
      ? 'started'
      : failed.includes(platform as PlatformName)
        ? 'failed'
        : 'starting',
  }))
}

/**
 * The methods LoopClaw has a function for, named as OpenClaw's admin HTTP RPC names them. The rest
 * of OpenClaw's allowlist is not offered and answers INVALID_REQUEST.
 */
export function adminRpcMethods(deps: AdminRpcDeps): Readonly<Record<string, AdminRpcMethod>> {
  const now = deps.now ?? Date.now
  const noParams = (params: unknown): void => void adminRpcParams(params, [])
  const methods: Record<string, AdminRpcMethod> = {
    health: (params) => {
      noParams(params)
      return { status: 'ok' }
    },
    status: (params) => {
      noParams(params)
      return {
        status: 'ok',
        model: deps.model ?? null,
        uptimeMs: now() - deps.startedAt,
        channels: channelStates(deps),
        scheduledJobs: deps.scheduler()?.list().length ?? null,
      }
    },
    'channels.status': (params) => {
      const given = adminRpcParams(params, ['channel', 'probe', 'timeoutMs'])
      const all = channelStates(deps)
      if (given.channel === undefined) return { ts: now(), channels: all }
      const name = adminRpcString(given, 'channel')
      const one = all.filter((entry) => entry.platform === name)
      if (one.length === 0) throw new AdminRpcError('NOT_FOUND', `no channel "${name}" is configured`)
      return { ts: now(), channels: one }
    },
    'agents.list': (params) => {
      noParams(params)
      return {
        agents: [
          { id: 'main', default: true },
          ...listClaws(deps.env).map((claw) => ({ id: claw.id, default: false })),
        ],
      }
    },
    'cron.status': (params) => {
      noParams(params)
      const scheduler = deps.scheduler()
      return { started: scheduler !== undefined, jobs: scheduler?.list().length ?? 0 }
    },
    'cron.list': (params) => {
      adminRpcParams(params, ['limit', 'offset'])
      return { jobs: requireScheduler(deps).list() }
    },
    'cron.get': (params) => {
      const id = jobIdOf(params)
      const job = requireScheduler(deps).list().find((entry) => entry.id === id)
      if (job === undefined) throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { job }
    },
    'cron.run': async (params) => {
      const given = adminRpcParams(params, ['id', 'jobId', 'mode'])
      const id = jobIdOf(given.mode === undefined ? given : { id: given.id, jobId: given.jobId })
      const scheduler = requireScheduler(deps)
      if (!scheduler.list().some((entry) => entry.id === id)) throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { id, outcome: await scheduler.fire(id) }
    },
    'cron.remove': async (params) => {
      const id = jobIdOf(params)
      if (!(await requireScheduler(deps).cancel(id))) throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { id, removed: true }
    },
  }
  const { devices } = deps
  if (devices !== undefined) {
    methods['device.pair.list'] = (params) => {
      noParams(params)
      return { pending: devices.pending().map(({ id, name, since, city }) => ({ requestId: id, name, since, ...(city === undefined ? {} : { city }) })) }
    }
    methods['device.pair.approve'] = async (params) => {
      const requestId = adminRpcString(adminRpcParams(params, ['requestId']), 'requestId')
      if (!devices.pending().some((entry) => entry.id === requestId))
        throw new AdminRpcError('NOT_FOUND', `no pending pairing request "${requestId}"`)
      const approval = await devices.approve(requestId)
      if (!approval.ok)
        throw approval.reason === 'unknown_request'
          ? new AdminRpcError('NOT_FOUND', `no pending pairing request "${requestId}"`)
          : new AdminRpcError('UNAVAILABLE', 'the approved device could not be saved')
      return { requestId, approved: true, name: approval.name }
    }
    methods['device.pair.reject'] = (params) => {
      const requestId = adminRpcString(adminRpcParams(params, ['requestId']), 'requestId')
      if (!devices.deny(requestId)) throw new AdminRpcError('NOT_FOUND', `no pending pairing request "${requestId}"`)
      return { requestId, rejected: true }
    }
    methods['device.pair.remove'] = async (params) => {
      const deviceId = adminRpcString(adminRpcParams(params, ['deviceId']), 'deviceId')
      if (!(await devices.revokeDevice(deviceId))) throw new AdminRpcError('NOT_FOUND', `no paired device "${deviceId}"`)
      return { deviceId, removed: true }
    }
  }
  return methods
}

/** `POST /api/v1/admin/rpc` ahead of `next`, behind the control token. */
export function adminRpcFirst(
  token: string,
  deps: AdminRpcDeps,
  write: (line: string) => void,
  next: PartialHandler | undefined,
): PartialHandler {
  const rpc = createAdminRpc({
    token,
    path: ADMIN_RPC_PATH,
    methods: adminRpcMethods(deps),
    onError: (error, method) => write(`admin rpc: ${method} failed: ${error instanceof Error ? error.message : String(error)}`),
  })
  return async (request) => (await rpc(request)) ?? next?.(request)
}
