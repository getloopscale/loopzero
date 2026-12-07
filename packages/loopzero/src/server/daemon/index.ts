/**
 * server/daemon: long-lived tasks `loopzero start` and `loopzero dev` run beside the HTTP server,
 * such as a bot holding a WebSocket to its platform. Import from `loopzero/server/daemon`.
 */

export { defineDaemon } from './define-daemon.js'
export type {
  DaemonContext,
  DaemonDefinition,
  DaemonOptions,
  DaemonStart,
  DaemonStop,
} from './daemon-types.js'

export { createDaemonQueue, JobsBackendNotConfiguredError } from './daemon-queue.js'
export type { DaemonQueue } from './daemon-queue.js'

export { createDaemonRunner } from './daemon-runner.js'
export type { DaemonRunner, DaemonRunnerOptions, DaemonTimers } from './daemon-runner.js'

export {
  DAEMON_MANIFEST_SCHEMA_VERSION,
  buildDaemonManifest,
  writeDaemonManifest,
} from './daemon-manifest.js'
export type { DaemonManifest, DaemonManifestEntry } from './daemon-manifest.js'

export { scanDaemons, listDaemonFiles, DuplicateDaemonNameError } from './daemon-scan.js'
export type { DaemonNode } from './daemon-scan.js'
