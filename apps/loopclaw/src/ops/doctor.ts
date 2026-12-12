import { existsSync, mkdirSync, statSync } from 'node:fs'
import type { Writable } from 'node:stream'

import {
  credentialShape,
  describeCredentialDefect,
  diagnose,
  renderDiagnosis,
  type Check,
} from 'loopzero-agents/doctor'

import { auditConfiguration, fixFindings } from '../security-audit.js'
import { configurationPath, includedConfigurationFiles, loadConfiguration } from '../config-file.js'
import { LoopClawBindError, LoopClawConfigError } from '../control-plane/errors.js'
import { onlineChecks } from './doctor-online.js'
import { checkPolicy } from './policy.js'
import { readControlPlaneSettings, requireModel } from '../control-plane/settings.js'
import { parseAuthorizationPolicy } from '../authorization/policy.js'
import { resolveInstance } from '../instance.js'
import { readSessionSettings } from '../sessions/session-settings.js'

/**
 * `loopclaw doctor` (B-399, OC-95): checks the configuration the start would see, then the model key
 * at the provider and the running instance (`doctor-online.ts`), which `--offline` skips. A
 * failed check names the variable and the defect, never the value. Exit 0 when nothing fails,
 * 3 while a check fails; warnings (the security audit's findings) do not change the exit.
 */

export interface DoctorIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  /** The HTTP client of the online checks; the global `fetch` when absent. */
  readonly fetch?: typeof fetch
}

/** What is wrong with a credential's shape, or undefined. The text never holds the credential. */
export function credentialDefect(value: string): string | undefined {
  const defect = credentialShape(value)
  return defect === 'ok' ? undefined : describeCredentialDefect(defect)
}

const KEYS = ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY']

/**
 * `--fix` (B-717): repairs only what has one safe fix and touches no value: the file and directory
 * modes of the security audit (SA-001, SA-002) and a missing `LOOPCLAW_STATE_DIR`, created at 0700.
 * Returns the lines to print. The configuration file is never rewritten.
 */
function repair(io: DoctorIo): string[] {
  const lines: string[] = []
  const env: NodeJS.ProcessEnv = { ...io.env }
  try {
    const path = loadConfiguration(env, io.homeDir) ?? configurationPath(env, io.homeDir)
    const fixed = fixFindings(auditConfiguration(io.env, io.homeDir), path)
    for (const id of fixed) lines.push(`fixed ${id}`)
  } catch {
    // an unreadable or missing named file is reported by the checks, not repaired
  }
  const stateDir = (env.LOOPCLAW_STATE_DIR ?? '').trim()
  if (stateDir !== '' && !existsSync(stateDir)) {
    try {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 })
      lines.push('fixed LOOPCLAW_STATE_DIR: created the state directory')
    } catch (error) {
      lines.push(
        `LOOPCLAW_STATE_DIR: cannot create the state directory: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}`,
      )
    }
  }
  return lines
}

/** LoopClaw's checks, in report order; aggregation and rendering belong to `loopzero-agents/doctor`. */
export function doctorChecks(io: DoctorIo): Check[] {
  const env: NodeJS.ProcessEnv = { ...io.env }
  const checks: Check[] = []
  const fail = (name: string, detail: string): void => {
    checks.push({ name, status: 'fail', detail })
  }
  let path = configurationPath(env, io.homeDir)
  try {
    path = loadConfiguration(env, io.homeDir) ?? path
    checks.push({ name: 'config', status: 'ok', detail: path })
    // OC-93: each file the configuration reads through an include line, nested ones too.
    for (const included of includedConfigurationFiles(path)) {
      checks.push({ name: 'include', status: 'ok', detail: included })
    }
  } catch (error) {
    checks.push({
      name: 'config',
      status: 'fail',
      detail: `${path}: ${(error as LoopClawConfigError).message}`,
    })
  }
  let modelReadable = false
  try {
    requireModel(env)
    modelReadable = true
    checks.push({ name: 'model', status: 'ok', detail: 'the model settings are readable' })
  } catch (error) {
    fail(
      'model',
      error instanceof LoopClawConfigError ? error.message : 'the model settings cannot be read',
    )
  }
  // OC-93: the start's own reading of its listener, token and thinking settings, so a file the start
  // refuses is never reported healthy. Run only once the model reads, which that reading repeats.
  if (modelReadable) {
    try {
      readControlPlaneSettings(env)
      // The owners, the DM policy and the chat workspace, read the way the start reads them: under
      // the profile's own targets, so a file the start refuses on any of them is not reported healthy.
      const instance = resolveInstance(env, { homeDir: io.homeDir })
      const started = { ...env, ...instance.overrides }
      parseAuthorizationPolicy(started)
      // A profile's own workspace is made by the start (`claimInstance`), so its absence is not a
      // refusal here, as in onboarding; an explicit LOOPCLAW_WORKSPACE must still exist.
      readSessionSettings(started, (path) =>
        path === instance.workspace && !existsSync(path) ? { isDirectory: () => true } : statSync(path),
      )
      checks.push({ name: 'settings', status: 'ok', detail: 'the start accepts the listener, owner and workspace settings' })
    } catch (error) {
      if (!(error instanceof LoopClawConfigError || error instanceof LoopClawBindError)) throw error
      fail('settings', error.message)
    }
  }
  const stateDir = (env.LOOPCLAW_STATE_DIR ?? '').trim()
  if (stateDir !== '' && !existsSync(stateDir))
    fail('state', 'LOOPCLAW_STATE_DIR names a directory that does not exist (fixable with --fix)')
  for (const key of KEYS) {
    const value = env[key]
    const defect = value === undefined || value.trim() === '' ? undefined : credentialDefect(value)
    if (defect !== undefined) fail('credential', `${key} ${defect}`)
  }
  for (const line of checkPolicy(env, path)) fail('policy', line)
  try {
    for (const finding of auditConfiguration(io.env, io.homeDir)) {
      checks.push({ name: 'security', status: 'warn', detail: `${finding.id}: ${finding.message}` })
    }
  } catch {
    // an unreadable configuration is reported by the config check
  }
  return checks
}

/** The environment the start would see: the process's, with the configuration file loaded over it. */
function startEnvironment(io: DoctorIo): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...io.env }
  try {
    loadConfiguration(env, io.homeDir)
  } catch {
    // an unreadable configuration is reported by the config check
  }
  return env
}

export interface DoctorOptions {
  readonly fix?: boolean
  /** Skip the key lookup at the provider and the knock on the running instance (#59). */
  readonly offline?: boolean
}

export async function doctor(io: DoctorIo, options: DoctorOptions = {}): Promise<number> {
  if (options.fix === true) for (const line of repair(io)) io.stdout.write(`${line}\n`)
  const checks = doctorChecks(io)
  if (options.offline !== true) checks.push(...(await onlineChecks(startEnvironment(io), io.fetch ?? fetch)))
  const diagnosis = diagnose(checks)
  io.stdout.write(`${renderDiagnosis(diagnosis)}\n`)
  return diagnosis.exitCode === 0 ? 0 : 3
}
