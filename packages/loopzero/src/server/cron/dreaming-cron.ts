/**
 * The nightly dream as a cron (#38). Run by the framework's scheduler, a tick happens once across
 * replicas that share the cron lock, which `createDreaming`'s own timer, one per process, cannot
 * promise.
 */
import type { CronDefinition } from './cron-types.js'
import { defineCron } from './define-cron.js'

/** One agent the cron dreams for: `loopzero-agents/dreaming`'s `Dreaming` fits `dreaming`. */
export interface DreamingCronAgent {
  readonly agentId: string
  readonly dreaming: { run(options: { trigger: 'schedule' }): Promise<unknown> }
  /** Runs before the dream, such as LoopMem's `reflect` on the agent's scope. */
  readonly reflect?: () => Promise<unknown>
}

export interface DreamingCronOptions {
  /** A 5-field cron, in UTC, such as `0 3 * * *`. */
  readonly schedule: string
  /** The agents to dream for, read at each tick. */
  readonly agents: () => readonly DreamingCronAgent[] | Promise<readonly DreamingCronAgent[]>
  /** Fire the latest missed tick once when the scheduler starts. */
  readonly catchUp?: 'latest'
}

/**
 * A cron that, at each tick, reflects and then dreams for every agent, one after the other. An
 * agent that fails does not stop the others; the tick then rejects naming each agent that failed
 * and why. Give the agents' `createDreaming` no schedule of its own, or they dream twice.
 */
export function defineDreamingCron(name: string, options: DreamingCronOptions): CronDefinition {
  return defineCron(name, {
    schedule: options.schedule,
    ...(options.catchUp === undefined ? {} : { catchUp: options.catchUp }),
    handler: async () => {
      const failures: string[] = []
      for (const agent of await options.agents()) {
        try {
          await agent.reflect?.()
          await agent.dreaming.run({ trigger: 'schedule' })
        } catch (error) {
          failures.push(
            `${agent.agentId}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      if (failures.length > 0) {
        throw new Error(`${name}: the dream failed for ${failures.join('; ')}`)
      }
    },
  })
}
