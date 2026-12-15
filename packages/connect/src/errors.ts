/** The user has to connect their account, for the first time or again, before the provider's tools work. */
export class ConnectionRequiredError extends Error {
  override readonly name = 'ConnectionRequiredError'
  constructor(
    readonly provider: string,
    /**
     * `missing`: never connected, or disconnected. `expired`: the provider no longer accepts the grant.
     * `unreadable`: saved with another `secret`.
     */
    readonly reason: 'missing' | 'expired' | 'unreadable',
  ) {
    super(`The user has to connect "${provider}" (${reason}).`)
  }
}

/** The provider refused a request or could not be reached. The message never carries a token. */
export class ConnectionProviderError extends Error {
  override readonly name = 'ConnectionProviderError'
  constructor(
    readonly provider: string,
    /** The provider's own error code, such as `invalid_grant`, or `http_<status>` or `unreachable`. */
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(`"${provider}" answered ${code}.`, options)
  }
}
