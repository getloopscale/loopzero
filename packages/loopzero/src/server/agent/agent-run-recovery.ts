/**
 * Durable agent turns for a server: each turn of a served agent is held under a lease and written
 * step by step (`loopzero-sdk` `runLeases`), and a worker continues the turns a stopped process left
 * unfinished.
 *
 * A lease names the session (`agentId` is the session id on these routes), not the agent, so each
 * agent gets a lease store of its own: the worker then knows which agent module continues a turn.
 * The recovered turn runs through {@link mountAgent}, the path a request takes, so its tools, its
 * approvals and its spans are the ones the agent always has.
 */
import { join } from 'node:path'

import type { AgentRunLeases } from 'loopzero-sdk'

import { warnOnce } from '../observability/logger.js'
import type { AgentNode } from '../scan/agent-scan.js'

import { mountAgent } from './mount-agent.js'
import { resolveModelApiKey } from './provider-resolver.js'

/** `agents.durableTurns` in `loopzero.config.ts`, once parsed. */
export interface DurableTurnsConfig {
  /** How long a turn's lease lasts between renewals. Default the SDK's, 30 seconds. */
  readonly leaseMs?: number
  /** How often the worker looks for turns to continue. Default 30 seconds. */
  readonly recoverEveryMs?: number
  /** How long a shutdown waits for running turns before leaving them to another process. */
  readonly drainTimeoutMs?: number
  /**
   * The lease store of each agent. Default: a directory per agent under the project's state
   * directory, shared by the processes of one machine. Instances on several machines need a shared
   * store, such as `PostgresAgentRunLeases` from `loopzero-storage-postgres` in a schema per agent.
   */
  readonly leases?: (agentName: string) => AgentRunLeases
}

/** Durable turns, resolved for one server process. */
export interface DurableTurns {
  leasesFor(agentName: string): AgentRunLeases
  readonly leaseMs: number | undefined
  readonly recoverEveryMs: number
  readonly drainTimeoutMs: number
}

/** The `durableTurns` option of {@link mountAgent} for one agent; empty when they are off. */
export function durableTurnsFor(
  durable: DurableTurns | undefined,
  agentName: string,
): { durableTurns?: { leases: AgentRunLeases; leaseMs?: number } } {
  if (durable === undefined) return {}
  return {
    durableTurns: {
      leases: durable.leasesFor(agentName),
      ...(durable.leaseMs !== undefined ? { leaseMs: durable.leaseMs } : {}),
    },
  }
}

const DEFAULT_RECOVER_EVERY_MS = 30_000
const DEFAULT_DRAIN_TIMEOUT_MS = 30_000

/**
 * Resolve `agents.durableTurns`. `false` turns durable turns off; absent turns them on with the
 * defaults. The SDK is imported here, once, so an app that serves no agent never loads it.
 */
export async function resolveDurableTurns(
  config: DurableTurnsConfig | false | undefined,
  projectRoot: string,
): Promise<DurableTurns | undefined> {
  if (config === false) return undefined
  const settings = config ?? {}
  const make = settings.leases ?? (await defaultLeaseStores(projectRoot))
  const stores = new Map<string, AgentRunLeases>()
  return {
    leasesFor(agentName) {
      let store = stores.get(agentName)
      if (store === undefined) {
        store = make(agentName)
        stores.set(agentName, store)
      }
      return store
    },
    leaseMs: settings.leaseMs,
    recoverEveryMs: settings.recoverEveryMs ?? DEFAULT_RECOVER_EVERY_MS,
    drainTimeoutMs: settings.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS,
  }
}

async function defaultLeaseStores(projectRoot: string): Promise<(name: string) => AgentRunLeases> {
  const [{ createFileAgentRunLeases }, { stateRoot }] = await Promise.all([
    import('loopzero-sdk'),
    import('loopzero-sdk/persistence'),
  ])
  const root = join(stateRoot(projectRoot), 'agent-runs')
  return (name) => createFileAgentRunLeases(join(root, encodeURIComponent(name)))
}

/** What became of one turn the worker found. */
export interface RecoveredTurn {
  readonly agentName: string
  readonly sessionId: string
  /** `taken` when another process continued or finished it first. */
  readonly outcome: 'continued' | 'deferred' | 'taken' | 'failed'
  readonly error?: string
}

export interface AgentRunRecoveryDeps {
  readonly agents: readonly AgentNode[]
  readonly loadModule: (filePath: string) => Promise<unknown>
  readonly projectRoot: string
  readonly durableTurns: DurableTurns
}

/** The text of the stream's error frame, with its code when the stream sent one. */
function streamedError(body: string): string | undefined {
  let code: string | undefined
  let text: string | undefined
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: {')) continue
    const frame = JSON.parse(line.slice('data: '.length)) as {
      type?: string
      errorText?: string
      data?: { code?: unknown }
    }
    if (frame.type === 'data-error-code' && typeof frame.data?.code === 'string') {
      code = frame.data.code
    }
    if (frame.type === 'error') text = frame.errorText ?? 'the turn failed'
  }
  if (text === undefined) return undefined
  return code === undefined ? text : `${code}: ${text}`
}

/** Continue the stopped turn of `sessionId`, through the route a request to `agent` takes. */
async function continueTurn(
  agent: AgentNode,
  sessionId: string,
  deps: AgentRunRecoveryDeps,
): Promise<RecoveredTurn> {
  const base = { agentName: agent.name, sessionId }
  const response = await mountAgent(
    await deps.loadModule(agent.filePath),
    // Nothing reads this request: a continuation takes no body and no caller.
    new Request(`http://localhost${agent.agentPath}`, { method: 'POST' }),
    resolveModelApiKey,
    {
      source: agent.filePath,
      csrfMode: 'off',
      projectRoot: deps.projectRoot,
      agentName: agent.name,
      ...durableTurnsFor(deps.durableTurns, agent.name),
      continuation: { sessionId, toolDecisions: [], recover: true },
    },
  )
  if (response.ok) {
    // The turn runs as the body streams, so read it to the end. A turn that failed midway still
    // answers 200: its stream carries the error.
    const failure = streamedError(await response.text())
    return failure === undefined
      ? { ...base, outcome: 'continued' }
      : { ...base, outcome: 'failed', error: failure }
  }
  const body = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string }
  }
  const code = body.error?.code
  // Another process took the turn over first, or holds its session while it continues it.
  if (code === 'AGENT_RUN_NOT_INTERRUPTED' || code === 'SESSION_BUSY') {
    return { ...base, outcome: 'taken' }
  }
  if (code === 'AGENT_RUN_DEFERRED') return { ...base, outcome: 'deferred' }
  return {
    ...base,
    outcome: 'failed',
    error: body.error?.message ?? `HTTP ${String(response.status)}`,
  }
}

/** One pass: every ended lease of every agent, continued one at a time. */
export async function recoverAgentTurns(deps: AgentRunRecoveryDeps): Promise<RecoveredTurn[]> {
  const recovered: RecoveredTurn[] = []
  for (const agent of deps.agents) {
    const ended = await deps.durableTurns.leasesFor(agent.name).expired()
    for (const lease of ended) {
      let turn: RecoveredTurn
      try {
        turn = await continueTurn(agent, lease.agentId, deps)
      } catch (err) {
        turn = {
          agentName: agent.name,
          sessionId: lease.agentId,
          outcome: 'failed',
          error: err instanceof Error ? err.message : String(err),
        }
      }
      if (turn.outcome === 'failed') {
        warnOnce(`agent_run_recovery.${agent.name}.${lease.agentId}`, {
          event: 'agent_run_recovery.failed',
          agent: agent.name,
          sessionId: lease.agentId,
          message: turn.error,
        })
      }
      recovered.push(turn)
    }
  }
  return recovered
}

export interface AgentRunRecoveryWorker {
  /** Stop looking; resolves once a pass in progress has ended. */
  stop(): Promise<void>
}

/**
 * Run {@link recoverAgentTurns} now and then every `recoverEveryMs`, one pass at a time. A pass
 * that throws (the lease store unreachable) is reported and the next one runs on schedule.
 */
function startAgentRunRecovery(deps: AgentRunRecoveryDeps): AgentRunRecoveryWorker {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pass: Promise<void> = Promise.resolve()
  const run = (): void => {
    pass = recoverAgentTurns(deps).then(
      (turns) => {
        for (const t of turns) {
          if (t.outcome === 'continued') {
            console.warn(
              `  [loopzero] continued the stopped turn of ${t.agentName} (${t.sessionId})`,
            )
          } else if (t.outcome === 'failed') {
            console.warn(
              `  [loopzero] could not continue the stopped turn of ${t.agentName} (${t.sessionId}): ${t.error ?? 'unknown error'}`,
            )
          }
        }
      },
      (err: unknown) => {
        warnOnce('agent_run_recovery.pass_failed', {
          event: 'agent_run_recovery.pass_failed',
          message: err instanceof Error ? err.message : String(err),
        })
      },
    )
    void pass.then(() => {
      if (stopped) return
      timer = setTimeout(run, deps.durableTurns.recoverEveryMs)
      timer.unref()
    })
  }
  run()
  return {
    async stop() {
      stopped = true
      clearTimeout(timer)
      await pass
    },
  }
}

interface ServedDurableTurns {
  readonly turns: DurableTurns
  readonly projectRoot: string
}
/** On `globalThis`: the server and the app's own code each load this module. */
const SERVED = Symbol.for('loopzero.singleton.durable-turns.served')
const shared = globalThis as { [SERVED]?: ServedDurableTurns }

/** The durable turns of the server this process runs, or `undefined` when it runs none. */
export const servedDurableTurns = (): ServedDurableTurns | undefined => shared[SERVED]

/** Durable turns as `loopzero start` runs them: the lease stores and the recovery worker. */
export interface StartedDurableTurns {
  readonly turns: DurableTurns
  readonly worker: AgentRunRecoveryWorker
}

/**
 * Resolve `agents.durableTurns` and start the recovery worker. `undefined` when the config turns
 * durable turns off or the app serves no agent, so such an app never loads the SDK.
 */
export async function startDurableTurns(
  config: DurableTurnsConfig | false | undefined,
  deps: Omit<AgentRunRecoveryDeps, 'durableTurns'>,
): Promise<StartedDurableTurns | undefined> {
  if (deps.agents.length === 0) return undefined
  const turns = await resolveDurableTurns(config, deps.projectRoot)
  if (turns === undefined) return undefined
  shared[SERVED] = { turns, projectRoot: deps.projectRoot }
  return { turns, worker: startAgentRunRecovery({ ...deps, durableTurns: turns }) }
}
