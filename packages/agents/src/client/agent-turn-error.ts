import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/**
 * A turn the server reported as failed, with the code it sent (getloopscale/loopzero#48).
 *
 * The message is the server's, which masks anything outside a short allowlist before a browser reads
 * it, so the code is what tells one failure from another: an app maps it to what the person can fix.
 */
export class AgentTurnError extends LoopZeroAgentError {
  override readonly name = 'AgentTurnError'
  constructor(message: string, code: string, options?: { readonly cause?: unknown }) {
    super(message, {
      code,
      isRetryable: false,
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
    })
  }
}
