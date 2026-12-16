import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import {
  httpScenarioDriver,
  parseScenarioFile,
  QaLabError,
  type QaRunReport,
  runScenarios,
  type ScenarioFile,
} from 'loopzero-host/qa-lab'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { readControlClientSettings } from '../control-client/settings.js'
import { readQaJudge } from './qa-judge.js'
import { SYNTHETIC_PATH } from './qa-wiring.js'

interface QaIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly cwd: string
  readonly stdout: { write: (text: string) => unknown }
  readonly stderr: { write: (text: string) => unknown }
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

const USAGE = 'loopclaw qa: expected validate <file> or run <file> [--scenario <id>]... [--fail-fast] [--json]'

async function loadFile(path: string | undefined, cwd: string): Promise<ScenarioFile> {
  if (path === undefined) throw new UsageError(USAGE)
  const full = resolve(cwd, path)
  let text: string
  try {
    text = await readFile(full, 'utf8')
  } catch (error) {
    throw new UsageError(`loopclaw qa: cannot read ${full} (${(error as NodeJS.ErrnoException).code ?? 'error'})`, { cause: error })
  }
  return parseScenarioFile(path, text)
}

function runFlags(args: readonly string[]): { file: string | undefined; only: string[]; failFast: boolean; json: boolean } {
  const rest = [...args]
  const only: string[] = []
  let file: string | undefined
  let failFast = false
  let json = false
  while (rest.length > 0) {
    const arg = rest.shift()!
    if (arg === '--json') json = true
    else if (arg === '--fail-fast') failFast = true
    else if (arg === '--scenario') {
      const id = rest.shift()
      if (id === undefined || id.startsWith('--')) throw new UsageError('loopclaw qa run: --scenario needs an id')
      only.push(id)
    } else if (arg.startsWith('--') || file !== undefined) throw new UsageError(USAGE)
    else file = arg
  }
  return { file, only, failFast, json }
}

function summary(report: QaRunReport): string {
  const lines = report.scenarios.map((scenario) => {
    const failed = scenario.steps.find((step) => !step.ok)
    const head = `${scenario.ok ? 'PASS' : 'FAIL'} ${scenario.id} (${scenario.durationMs} ms)`
    return failed === undefined ? head : `${head}\n  step ${failed.index} (${failed.type}): ${failed.error ?? 'failed'}`
  })
  return `${lines.join('\n')}\n${report.passed} passed, ${report.failed} failed, run ${report.runId}\n`
}

/**
 * `loopclaw qa validate <file>` checks a scenario file offline. `loopclaw qa run <file>` drives the
 * running instance's synthetic channel (`LOOPCLAW_SYNTHETIC_CHANNEL=on`) over its `/synthetic`
 * routes with the control token; `--json` prints the whole report. `judge` steps are scored here, by
 * the model `LOOPCLAW_QA_JUDGE_MODEL` names. Exit 0 when every scenario
 * passed, 1 when one failed or the instance did not answer, 2 for a bad file or scenario id.
 */
export async function qaCommand(args: readonly string[], io: QaIo): Promise<number> {
  try {
    return await qaVerb(args, io)
  } catch (error) {
    if (!(error instanceof QaLabError)) throw error
    io.stderr.write(`loopclaw qa: ${error.message}\n`)
    // A file or scenario id the person got wrong is a usage error; an instance that did not answer is not.
    return error.code === 'scenario_file_invalid' || error.code === 'scenario_not_found' || error.code === 'judge_missing' ? 2 : 1
  }
}

async function qaVerb(args: readonly string[], io: QaIo): Promise<number> {
  const [verb, ...rest] = args
  if (verb === 'validate') {
    if (rest.length !== 1) throw new UsageError(USAGE)
    const file = await loadFile(rest[0], io.cwd)
    io.stdout.write(`ok ${rest[0]}: ${file.scenarios.length} scenario(s)\n`)
    return 0
  }
  if (verb !== 'run') throw new UsageError(USAGE)
  const flags = runFlags(rest)
  const file = await loadFile(flags.file, io.cwd)
  loadConfiguration(io.env, io.homeDir)
  const { url, token } = readControlClientSettings(io.env)
  const baseUrl = `${url.replace(/^ws:/, 'http:').replace(/\/control$/, '')}${SYNTHETIC_PATH}`
  const driver = httpScenarioDriver({ baseUrl, token, ...(io.fetch === undefined ? {} : { fetch: io.fetch }) })
  const judge = readQaJudge(io.env)
  const report = await runScenarios(file, driver, {
    ...(judge === undefined ? {} : { judge }),
    ...(flags.only.length === 0 ? {} : { only: flags.only }),
    failFast: flags.failFast,
  })
  io.stdout.write(flags.json ? `${JSON.stringify(report)}\n` : summary(report))
  return report.ok ? 0 : 1
}
