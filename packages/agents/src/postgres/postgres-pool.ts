// OC-131: the connection side of the PostgreSQL stores: the pool shape they accept and an opener
// that loads the optional `pg` driver only when a deployment asks for PostgreSQL.
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** One statement and its rows. A `pg` `Pool` and a `pg` `PoolClient` both satisfy it. */
export interface PostgresQueryable {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- rows are typed by the caller, as `pg` types them
  query<R = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: R[] }>
}

/** A connection checked out of a pool, so several statements share one transaction. */
export interface PostgresClient extends PostgresQueryable {
  release(error?: Error | boolean): void
}

/**
 * What the PostgreSQL stores need from a pool: single statements, and a dedicated connection for
 * the migrations, which run in one transaction under an advisory lock. A `pg` `Pool` satisfies it.
 */
export interface PostgresPool extends PostgresQueryable {
  connect(): Promise<PostgresClient>
  end?(): Promise<void>
}

/** `openPostgresPool` could not load the `pg` driver. Install it next to this package. */
export class PostgresDriverMissingError extends LoopZeroAgentError {
  override readonly name = 'PostgresDriverMissingError'

  constructor(cause: unknown) {
    super(
      'PostgreSQL storage needs the "pg" package, an optional peer dependency of loopzero-agents: install it next to your app',
      { code: 'POSTGRES_DRIVER_MISSING', isRetryable: false, cause },
    )
  }
}

/** A connection string that is not a `postgres://` or `postgresql://` URL. */
export class PostgresConnectionStringError extends LoopZeroAgentError {
  override readonly name = 'PostgresConnectionStringError'

  constructor(detail: string) {
    super(`invalid PostgreSQL connection string: ${detail}`, {
      code: 'POSTGRES_CONNECTION_STRING_INVALID',
      isRetryable: false,
    })
  }
}

/** The part of the `pg` module the opener uses. */
interface PgModule {
  readonly Pool?: new (config: { connectionString: string }) => PgPool
  readonly default?: { readonly Pool?: new (config: { connectionString: string }) => PgPool }
}

interface PgPool extends PostgresPool {
  on(event: 'error', listener: (error: Error) => void): unknown
  end(): Promise<void>
}

/** Test seam: how the driver module is loaded. */
export type PgModuleLoader = () => Promise<unknown>

// The specifier is widened to `string` so the compiler never resolves the optional peer's own types;
// the shape the opener needs is declared above.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- see the comment above
const loadPg: PgModuleLoader = () => import(/* @vite-ignore */ 'pg' as string)

/**
 * A pool for `connectionString` (a `postgres://` or `postgresql://` URL; `sslmode` and the other
 * parameters are read by the driver). The string is checked now; the `pg` driver is imported on the
 * first query, so an app that keeps its state in files never needs it installed, and an app that
 * asked for PostgreSQL without installing it gets {@link PostgresDriverMissingError} from that query.
 * The caller owns the pool and ends it; `end` before any query loads nothing.
 *
 * An idle connection the server drops (a restart, a failover) is reported as a process warning
 * named `PostgresIdleConnectionLost`; the pool discards it and the next query reconnects. Without a
 * listener that event would end the process.
 */
export function openPostgresPool(
  connectionString: string,
  options: { readonly loadDriver?: PgModuleLoader } = {},
): PostgresPool & { end(): Promise<void> } {
  if (!/^postgres(ql)?:\/\//i.test(connectionString)) {
    throw new PostgresConnectionStringError('it must start with postgres:// or postgresql://')
  }
  try {
    new URL(connectionString)
  } catch {
    throw new PostgresConnectionStringError('it is not a valid URL')
  }
  let opened: Promise<PgPool> | undefined
  const pool = (): Promise<PgPool> => {
    opened ??= (options.loadDriver ?? loadPg)().then(
      (loaded) => {
        const mod = loaded as PgModule
        const Pool = mod.Pool ?? mod.default?.Pool
        if (Pool === undefined)
          throw new PostgresDriverMissingError(new Error('the loaded "pg" module has no Pool'))
        const created = new Pool({ connectionString })
        created.on('error', (error) => {
          process.emitWarning(
            `an idle PostgreSQL connection was closed: ${error.message}`,
            'PostgresIdleConnectionLost',
          )
        })
        return created
      },
      (cause: unknown) => {
        throw new PostgresDriverMissingError(cause)
      },
    )
    return opened
  }
  return {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- rows are typed by the caller
    query: async <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      (await pool()).query<R>(sql, params),
    connect: async () => (await pool()).connect(),
    end: async () => {
      if (opened !== undefined) await (await opened).end()
    },
  }
}
