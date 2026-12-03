import type { Writable } from 'node:stream'

import { createJsonlLedger, type ApprovalRecord } from 'loopzero-agents/auth'
import { createPostgresApprovalLedger } from 'loopzero-agents/postgres'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { type DatabaseDeps, openDatabasePool, readDatabaseSetting, RECEIPTS_TABLE } from '../database-setting.js'
import { resolveInstance } from '../instance.js'
import { commandOfReceipt } from '../tools/exec-approval.js'

/**
 * `loopclaw audit [--run <id>]`: the decision receipts of the exec gate, one line each: when, the
 * run, the tool, the command, whether it ran and who decided. `--run` takes an id or a prefix of one.
 */
export interface AuditIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  readonly stderr: Writable
  /** Test seam: the PostgreSQL pool the receipts are read from under `LOOPCLAW_DATABASE`. */
  readonly database?: DatabaseDeps
}

const USAGE_TEXT = 'loopclaw audit: expected [--run <id>]'

export async function auditCommand(args: readonly string[], io: AuditIo): Promise<number> {
  let run: string | undefined
  if (args.length === 2 && args[0] === '--run' && !args[1]!.startsWith('-')) run = args[1]
  else if (args.length > 0) throw new UsageError(USAGE_TEXT)
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const stateDir =
    env.LOOPCLAW_STATE_DIR?.trim() || resolveInstance(env, { homeDir: io.homeDir }).stateDirectory
  if (stateDir === undefined || stateDir === '') {
    io.stderr.write(
      'loopclaw: LOOPCLAW_STATE_DIR must be set to the directory LoopClaw keeps its activity ledger in\n',
    )
    return 1
  }
  const records = (await readReceipts(env, stateDir, io.database)).filter(
    (entry) => run === undefined || entry.runId.startsWith(run),
  )
  if (records.length === 0) {
    io.stderr.write(`loopclaw: no activity recorded${run === undefined ? '' : ` for run ${run}`}\n`)
    return 1
  }
  for (const entry of records) {
    const verdict = entry.allowed ? 'approved' : 'refused'
    io.stdout.write(
      `${entry.at} run=${entry.runId} ${entry.tool} ${verdict} by ${entry.decidedBy} (${entry.reason}): ${JSON.stringify(commandOfReceipt(entry))}\n`,
    )
  }
  return 0
}

/** The receipts from where the instance keeps them: PostgreSQL under `LOOPCLAW_DATABASE` (OC-131), else the state directory. */
async function readReceipts(
  env: NodeJS.ProcessEnv,
  stateDir: string,
  deps: DatabaseDeps | undefined,
): Promise<ApprovalRecord[]> {
  const database = readDatabaseSetting(env)
  if (database.engine === 'files') return createJsonlLedger(stateDir).read()
  const pool = openDatabasePool(database.dsn, deps)
  try {
    return await createPostgresApprovalLedger(pool, { table: RECEIPTS_TABLE }).read()
  } finally {
    await pool.end()
  }
}
