import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { WorkerTurnFailureCode } from './worker-frames.js'

/**
 * A worker turn that did not finish: `failureCode` says why. The message names the worker and the
 * session, never a credential.
 */
export class WorkerTurnError extends LoopZeroAgentError {
  override readonly name = 'WorkerTurnError'
  constructor(
    readonly failureCode: WorkerTurnFailureCode,
    message: string,
  ) {
    super(message, {
      code: 'WORKER_TURN',
      // A worker that is offline, busy or dropped may be back; the rest repeat on a retry.
      isRetryable:
        failureCode === 'worker_offline' ||
        failureCode === 'worker_busy' ||
        failureCode === 'worker_disconnected',
    })
  }
}

/** Why a worker's connection to the gateway could not open or ended. */
export type WorkerHostFailureCode =
  /** The gateway refused the credential: the device is not approved, or was revoked. */
  | 'unauthorized'
  /** The gateway could not be reached. */
  | 'unreachable'
  /** The gateway refused the hello (another protocol revision, a name already connected). */
  | 'refused'
  /** The address or options are wrong. */
  | 'bad_options'

/** A worker's connection to the gateway failed. The message never contains the credential. */
export class WorkerHostError extends LoopZeroAgentError {
  override readonly name = 'WorkerHostError'
  constructor(
    readonly failureCode: WorkerHostFailureCode,
    message: string,
  ) {
    super(message, { code: 'WORKER_HOST', isRetryable: failureCode === 'unreachable' })
  }
}
