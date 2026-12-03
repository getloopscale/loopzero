import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import { PostgresSchemaDriftError, PostgresSchemaTooNewError } from './migrations.js'

/** What a PostgreSQL store was doing when it failed. */
export type PostgresStoreOperation =
  | 'migrate'
  | 'append'
  | 'read'
  | 'record'
  | 'query'
  | 'configure'

/** SQLSTATE classes and socket codes that mean the server could not be reached or went away. */
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EPIPE',
  '57P01',
  '57P03',
])

function isConnectionFailure(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | null)?.code
  return typeof code === 'string' && (CONNECTION_CODES.has(code) || code.startsWith('08'))
}

/**
 * A PostgreSQL store failed. The message names the table and the operation; `cause` is the driver's
 * error. Retryable when the server could not be reached or dropped the connection.
 */
export class PostgresStoreError extends LoopZeroAgentError {
  override readonly name = 'PostgresStoreError'

  constructor(
    readonly operation: PostgresStoreOperation,
    readonly table: string,
    detail: string,
    cause?: unknown,
  ) {
    super(`PostgreSQL ${operation} on "${table}" failed: ${detail}`, {
      code: 'POSTGRES_STORE_FAILED',
      isRetryable: isConnectionFailure(cause),
      ...(cause === undefined ? {} : { cause }),
    })
  }

  /** A table name the stores refuse, before any statement runs. */
  static invalidTable(table: string): PostgresStoreError {
    return new PostgresStoreError(
      'configure',
      table,
      'invalid table name (lowercase letters, digits and underscores, at most 52 characters, not starting with a digit)',
    )
  }

  /** Run `body`, turning a driver failure into a {@link PostgresStoreError}; typed errors pass through. */
  static async wrap<T>(
    operation: PostgresStoreOperation,
    table: string,
    body: () => Promise<T>,
  ): Promise<T> {
    try {
      return await body()
    } catch (error) {
      if (
        error instanceof PostgresStoreError ||
        error instanceof PostgresSchemaTooNewError ||
        error instanceof PostgresSchemaDriftError
      ) {
        throw error
      }
      throw new PostgresStoreError(
        operation,
        table,
        error instanceof Error ? error.message : String(error),
        error,
      )
    }
  }
}
