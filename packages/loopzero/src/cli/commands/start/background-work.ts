import { resolve } from 'node:path'

import type { LoopZeroConfig } from '../../../config/schema.js'
import { cronLockFromConfig } from '../../../server/cron/cron-lock-from-config.js'
import { createCronScheduler } from '../../../server/cron/cron-runtime-node.js'
import { createDaemonRunner, type DaemonRunner } from '../../../server/daemon/daemon-runner.js'
import { jobBackendFromConfig } from '../../../server/jobs/job-backend-from-config.js'

import { loadCronDefinitions } from './cron-bootstrap.js'
import { loadDaemonDefinitions } from './daemon-bootstrap.js'
import { loadJobDefinitions, prepareJobBackend, startJobWorker } from './job-bootstrap.js'

/** What `loopzero start` runs beside the HTTP server: the cron scheduler, the job worker and the daemons. */
export interface BackgroundWork {
  /** Boot-log lines, one per kind of work that was declared. */
  readonly summaries: readonly string[]
  /**
   * Stop scheduling and polling, then stop the daemons; resolves after the job in progress, if any,
   * has finished and the daemons' stop functions have settled.
   */
  stop(): Promise<void>
}

/**
 * Load `.loopzero/crons.json`, `.loopzero/jobs.json` and `.loopzero/daemons.json` and start what
 * they declare.
 *
 * Crons (loopzero#324) and jobs (getloopscale/loopzero#1010) are both build artifacts the node target
 * announces as "run by `loopzero start`", and until #1010 only the crons were.
 */
export async function startBackgroundWork(
  config: Pick<LoopZeroConfig, 'jobs' | 'cron'>,
  distDir: string,
  projectRoot: string,
  loadModule: (filePath: string) => unknown,
): Promise<BackgroundWork> {
  // #1072 — the job table exists before a cron, a route or the worker can touch it, and a boot that
  // cannot create it rejects here, before `start` listens.
  await prepareJobBackend(config)
  const summaries: string[] = []
  const cronDefinitions = await loadCronDefinitions(
    resolve(distDir, 'crons.json'),
    projectRoot,
    loadModule,
  )
  let scheduler: ReturnType<typeof createCronScheduler> | undefined
  if (cronDefinitions.length > 0) {
    // #1016 — each replica runs this scheduler; the lock decides which one runs a tick.
    const { lock, description } = cronLockFromConfig(config)
    scheduler = createCronScheduler(cronDefinitions, {
      lock,
      backend: jobBackendFromConfig(config),
    })
    scheduler.start()
    summaries.push(`Crons: ${String(cronDefinitions.length)} scheduled in-process, ${description}`)
  }

  const jobDefinitions = await loadJobDefinitions(
    resolve(distDir, 'jobs.json'),
    projectRoot,
    loadModule,
  )
  const jobs = startJobWorker(config, jobDefinitions)
  if (jobs.summary !== undefined) summaries.push(jobs.summary)

  const daemonDefinitions = await loadDaemonDefinitions(
    resolve(distDir, 'daemons.json'),
    projectRoot,
    loadModule,
  )
  let daemons: DaemonRunner | undefined
  if (daemonDefinitions.length > 0) {
    daemons = createDaemonRunner(daemonDefinitions, {
      stopTimeoutMs: config.jobs?.worker.shutdownTimeoutMs,
      backend: jobBackendFromConfig(config),
    })
    daemons.start()
    summaries.push(`Daemons: ${String(daemonDefinitions.length)} running in-process`)
  }

  return {
    summaries,
    async stop() {
      scheduler?.stop()
      if (jobs.worker !== undefined) {
        await jobs.worker.stop()
        console.log('  [loopzero] jobs worker stopped')
      }
      // Daemons stop LAST: a job still draining may use a connection a daemon holds (a bot client
      // posting the job's result), so it is closed only after the worker has finished.
      if (daemons !== undefined) {
        await daemons.stop()
        console.log('  [loopzero] daemons stopped')
      }
    },
  }
}
