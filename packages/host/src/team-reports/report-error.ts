import { HostError } from '../host-error.js'

/** Why a team report could not be built. Stable, machine-readable. */
export type TeamReportErrorCode =
  | 'invalid_options'
  | 'invalid_period'
  | 'source_failed'
  | 'all_sources_failed'

/** A team report could not be built, or one of its sources failed. The message names which. */
export class TeamReportError extends HostError {
  declare readonly code: TeamReportErrorCode
  /** The HTTP status a source answered with, when that is what failed. */
  readonly status: number | undefined

  constructor(
    code: TeamReportErrorCode,
    message: string,
    options?: { cause?: unknown; status?: number },
  ) {
    super(code, message, options)
    this.name = 'TeamReportError'
    this.status = options?.status
  }
}
