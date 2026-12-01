import { HostError } from '../host-error.js'

/** Why a session capability refused a request. Stable, machine-readable. */
export type SessionErrorCode =
  | 'invalid_input'
  | 'unknown_session'
  | 'target_required'
  | 'target_not_allowed'
  | 'unknown_project'
  | 'already_bound'
  | 'git_failed'
  | 'invalid_progress_card'

/**
 * A session capability (create, snooze, project, progress card) refused a request. The message says
 * what was asked and what was expected, so a model reading it as a tool result can correct the call.
 */
export class SessionError extends HostError {
  declare readonly code: SessionErrorCode

  constructor(code: SessionErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'SessionError'
  }
}

/** A state file of a session capability could not be read as one. Not retryable: the same file is refused the same way. */
export class SessionStateFileError extends HostError {
  readonly file: string

  constructor(file: string, detail: string, options?: { cause?: unknown }) {
    super('invalid_state_file', `${file}: ${detail}`, options)
    this.name = 'SessionStateFileError'
    this.file = file
  }
}
