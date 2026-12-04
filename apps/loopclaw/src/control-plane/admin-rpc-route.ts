import { randomUUID } from 'node:crypto'

import type { DevicePairing } from 'loopzero-agents/control'
import type { ScheduledJob, ScheduledJobChanges, Scheduler } from 'loopzero-agents/tools'
import type { PlatformName } from 'loopzero-gateway'
import {
  AdminRpcError,
  adminRpcParams,
  adminRpcString,
  createAdminRpc,
  type AdminRpcMethod,
} from 'loopzero-host/admin-rpc'
import { operatorConsoleMethods, type OperatorConsoleSources } from 'loopzero-host/operator-console'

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
  /**
   * The operator console's sources (OC-153): `logs.tail`, `sessions.usage`, `sessions.list` and
   * `exec.approvals.*`, behind the same token. Absent: those methods are not offered.
   */
  readonly console?: OperatorConsoleSources
  /** `push.web.*` (OC-153): the operator panel subscribes a browser to Web Push through them. Absent: not offered. */
  readonly webPush?: Readonly<Record<string, AdminRpcMethod>>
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

/** An optional string param: absent stays absent, anything but a non-blank string is refused. */
function optionalString(given: Readonly<Record<string, unknown>>, key: string): string | undefined {
  if (given[key] === undefined) return undefined
  return adminRpcString(given, key)
}

/** The job a `cron.add` describes, checked: a cron, a prompt and a target on a configured channel. */
function newJobOf(deps: AdminRpcDeps, params: unknown, createdAt: number): ScheduledJob {
  const given = adminRpcParams(params, ['name', 'cron', 'timezone', 'prompt', 'target', 'paused'])
  const target = given.target
  if (typeof target !== 'object' || target === null || Array.isArray(target))
    throw new AdminRpcError('INVALID_REQUEST', 'params.target must be { platform, channelId }')
  const where = adminRpcParams(target, ['platform', 'channelId'])
  const platform = adminRpcString(where, 'platform')
  if (!deps.platforms.includes(platform))
    throw new AdminRpcError('INVALID_REQUEST', `params.target.platform must be a configured channel (${deps.platforms.join(', ') || 'none'})`)
  if (given.paused !== undefined && typeof given.paused !== 'boolean')
    throw new AdminRpcError('INVALID_REQUEST', 'params.paused must be a boolean')
  const name = optionalString(given, 'name')
  const timezone = optionalString(given, 'timezone')
  return {
    id: `job-${randomUUID().slice(0, 8)}`,
    ...(name === undefined ? {} : { name }),
    cron: adminRpcString(given, 'cron'),
    ...(timezone === undefined ? {} : { timezone }),
    prompt: adminRpcString(given, 'prompt'),
    target: { platform, channelId: adminRpcString(where, 'channelId') },
    ...(given.paused === true ? { paused: true } : {}),
    createdAt,
  }
}

/** The changes of a `cron.update`: name, cron, timezone (`null` removes it) and prompt. */
function jobChangesOf(given: Readonly<Record<string, unknown>>): ScheduledJobChanges {
  const patch = given.patch
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch))
    throw new AdminRpcError('INVALID_REQUEST', 'params.patch must be an object of name, cron, timezone and prompt')
  const fields = adminRpcParams(patch, ['name', 'cron', 'timezone', 'prompt'])
  const name = optionalString(fields, 'name')
  const cron = optionalString(fields, 'cron')
  const prompt = optionalString(fields, 'prompt')
  const timezone = fields.timezone === null ? null : optionalString(fields, 'timezone')
  if (name === undefined && cron === undefined && prompt === undefined && timezone === undefined)
    throw new AdminRpcError('INVALID_REQUEST', 'params.patch changes nothing')
  return {
    ...(name === undefined ? {} : { name }),
    ...(cron === undefined ? {} : { cron }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(timezone === undefined ? {} : { timezone }),
  }
}

/** A schedule the scheduler refused (a bad cron, an unusable `@every`) is the caller's mistake. */
async function scheduleOrRefuse<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof AdminRpcError) throw error
    throw new AdminRpcError('INVALID_REQUEST', error instanceof Error ? error.message : String(error), { cause: error })
  }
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
        // Read live: the console's `config.set` and a hot reload change the model without a restart.
        model: deps.env.LOOPCLAW_MODEL?.trim() || deps.model || null,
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
    'cron.add': async (params) => {
      const scheduler = requireScheduler(deps)
      const job = newJobOf(deps, params, now())
      const next = await scheduleOrRefuse(() => scheduler.add(job))
      return { job, ...(next.nextRunAt === undefined ? {} : { nextRunAt: next.nextRunAt }) }
    },
    'cron.update': async (params) => {
      const given = adminRpcParams(params, ['id', 'jobId', 'patch'])
      const id = jobIdOf({ id: given.id, jobId: given.jobId })
      const changes = jobChangesOf(given)
      const job = await scheduleOrRefuse(() => requireScheduler(deps).update(id, changes))
      if (job === undefined) throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { job }
    },
    'cron.pause': async (params) => {
      const id = jobIdOf(params)
      if (!(await requireScheduler(deps).pause(id))) throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { id, paused: true }
    },
    'cron.resume': async (params) => {
      const id = jobIdOf(params)
      if (!(await scheduleOrRefuse(() => requireScheduler(deps).resume(id))))
        throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`)
      return { id, paused: false }
    },
    'cron.runs': (params) => {
      const given = adminRpcParams(params, ['id', 'jobId'])
      const id = given.id === undefined && given.jobId === undefined ? undefined : jobIdOf(given)
      return { runs: requireScheduler(deps).runs(id) }
    },
  }
  if (deps.console !== undefined) Object.assign(methods, operatorConsoleMethods(deps.console))
  if (deps.webPush !== undefined) Object.assign(methods, deps.webPush)
  const { devices } = deps
  if (devices !== undefined) {
    methods['device.pair.list'] = (params) => {
      noParams(params)
      return {
        pending: devices.pending().map(({ id, name, since, city }) => ({ requestId: id, name, since, ...(city === undefined ? {} : { city }) })),
        paired: devices.paired().map(({ id, name, city }) => ({ deviceId: id, name, ...(city === undefined ? {} : { city }) })),
      }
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
