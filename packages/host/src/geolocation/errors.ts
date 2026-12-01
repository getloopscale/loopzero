import { HostError } from '../host-error.js'

/** Why `loopzero-host/geolocation` refused something. Stable and machine-readable. */
export type GeolocationErrorCode =
  | 'invalid_option'
  | 'database_missing'
  | 'database_unreadable'
  | 'database_malformed'

/**
 * A geolocation failure: an option out of range, or a city database file that is absent, cannot be
 * read, or is not an MMDB database. Raised when the locator is opened, never by a lookup.
 */
export class GeolocationError extends HostError {
  declare readonly code: GeolocationErrorCode
  /** The database file the error is about, when there is one. */
  readonly databaseFile: string | undefined

  constructor(
    code: GeolocationErrorCode,
    message: string,
    options?: { cause?: unknown; databaseFile?: string },
  ) {
    super(code, message, options)
    this.name = 'GeolocationError'
    this.databaseFile = options?.databaseFile
  }
}
