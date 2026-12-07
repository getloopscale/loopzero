/**
 * Daemon primitive types: a long-lived task `loopzero start` runs beside the HTTP server.
 */

import type { LoopZeroLogger } from '../observability/logger.js'

import type { DaemonQueue } from './daemon-queue.js'

/** What a daemon's `start` may return to be called on shutdown. */
export type DaemonStop = () => void | Promise<void>

export interface DaemonContext {
  /**
   * Enqueue jobs from this daemon. There is no outbox to flush, since a daemon has no handler that
   * returns: each call writes the job to `jobs.backend` at once and resolves with its id. Use
   * `idempotencyKey` to enqueue one job per incoming event even when the event arrives twice.
   * Without `jobs.backend`, calls reject with `JobsBackendNotConfiguredError`.
   */
  readonly queue: DaemonQueue
  /** Aborted when the server shuts down. Pass it to whatever the daemon opens, or listen to it. */
  readonly signal: AbortSignal
  /** Structured logger whose lines carry `component: "loopzero:daemon"` and the daemon's name. */
  readonly log: LoopZeroLogger
}

/**
 * Open the connection (or start the loop) and return once it is up. The returned function, if any,
 * is called on shutdown. A throw or a rejection is logged and `start` is called again later with
 * exponential backoff; a `start` that resolved is never called again, so the daemon owns its own
 * reconnection from then on.
 */
// `void` in the union lets `start() {}` and `async start() {}` type-check: with `undefined` instead,
// TypeScript rejects a function that only falls off its end.
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
export type DaemonStart = (ctx: DaemonContext) => void | DaemonStop | Promise<void | DaemonStop>

export interface DaemonOptions {
  start: DaemonStart
}

export interface DaemonDefinition {
  readonly name: string
  readonly start: DaemonStart
}
