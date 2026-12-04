import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** Why a dreaming call was refused. Stable and machine-readable. */
export type DreamingErrorCode =
  | 'DREAMING_CONFIG_INVALID'
  | 'DREAMING_BUSY'
  | 'DREAMING_RUN_NOT_FOUND'
  | 'DREAMING_NOTHING_TO_UNDO'
  | 'DREAMING_STATE_UNREADABLE'

/**
 * A dreaming option out of range or a bad schedule (`DREAMING_CONFIG_INVALID`), a run asked for
 * while another holds the lock (`DREAMING_BUSY`), an undo of a run that is not kept or added
 * nothing (`DREAMING_RUN_NOT_FOUND`, `DREAMING_NOTHING_TO_UNDO`), or a state file that cannot be
 * parsed (`DREAMING_STATE_UNREADABLE`). The message names the option, the run or the file.
 */
export class DreamingError extends LoopZeroAgentError {
  override readonly name = 'DreamingError'
  declare readonly code: DreamingErrorCode

  constructor(code: DreamingErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(message, { code, isRetryable: code === 'DREAMING_BUSY', ...options })
  }
}
