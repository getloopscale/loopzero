/**
 * `loopzero-agents/postgres` (OC-131): PostgreSQL backends for the stores of this package, behind the
 * same interfaces as the file and in-memory ones: scheduled jobs (`JobStore`), the approval gate's
 * decision receipts (`ApprovalLedger`), usage records (`UsageStorageAdapter`), notifications into
 * a session (`NotificationStore`) and what each session follows (`SignalSubscriptionStore`). Each
 * store applies its own migration track, recorded in `<table>_migrations`, under an advisory lock.
 *
 * Its own subpath because it is Node-only and loads `pg`, an optional peer dependency, on first use.
 */
export {
  copyJobs,
  createPostgresJobStore,
  JobCopyError,
  JobCopyUnsupportedError,
} from './schedule/postgres-job-store.js'
export {
  createPostgresApprovalLedger,
  type PostgresApprovalLedger,
} from './postgres/postgres-approval-ledger.js'
export {
  createPostgresNotificationStore,
  type PostgresNotificationStore,
} from './postgres/postgres-notification-store.js'
export {
  createPostgresSignalSubscriptionStore,
  type PostgresSignalSubscriptionStore,
} from './postgres/postgres-signal-subscription-store.js'
export {
  createPostgresUsageStorage,
  type PostgresUsageStorage,
} from './postgres/postgres-usage-storage.js'
export {
  openPostgresPool,
  PostgresConnectionStringError,
  PostgresDriverMissingError,
  type PgModuleLoader,
  type PostgresClient,
  type PostgresPool,
  type PostgresQueryable,
} from './postgres/postgres-pool.js'
export {
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
  type PostgresMigrationOutcome,
} from './postgres/migrations.js'
export { PostgresStoreError, type PostgresStoreOperation } from './postgres/postgres-store-error.js'
