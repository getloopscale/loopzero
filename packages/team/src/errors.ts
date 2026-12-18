/** What went wrong, for a caller that branches on it. */
export type TeamErrorCode =
  /** Two bots in the cast have the same handle. */
  | 'duplicate_bot'
  /** A handle that is not in the cast. */
  | 'unknown_bot'
  /** A gate the team does not declare. */
  | 'unknown_gate'
  /** An outcome the gate's schema does not accept, from the code or from the owner. */
  | 'invalid_outcome'
  /** The bot's answer is not JSON its gate's schema accepts. Nothing is decided. */
  | 'invalid_bot_outcome'
  /** A request id the store does not have. */
  | 'unknown_request'
  /** A `decide` key that is empty. */
  | 'invalid_key'

export class TeamError extends Error {
  override readonly name = 'TeamError'
  constructor(
    readonly code: TeamErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}
