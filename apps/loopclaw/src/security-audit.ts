import { dirname } from 'node:path'
import type { Writable } from 'node:stream'

import { configurationPath, loadConfiguration, loopclawConfig } from './config-file.js'
import { isLoopback } from './control-plane/bind.js'
import { UsageError } from './cli-args.js'

/**
 * `loopclaw security audit [--fix]` (B-708, OC-89): reads the configuration the start would see
 * and reports risky settings by id. A finding names the setting, never its value, which may be a
 * token. `--fix` repairs only what is safe to change without a person: the permissions of the
 * configuration file and of LoopClaw's own directory. A setting that changes behaviour (a bind, a
 * policy, a sandbox mode, a token) is reported and left as it is.
 */

export interface Finding {
  readonly id: string
  readonly message: string
  readonly fixable: boolean
  /** The file or directory a mode finding (SA-001, SA-002) is about: the configuration file, a file it includes, or a directory of either. */
  readonly path?: string
}

const MIN_TOKEN_LENGTH = 32

type Env = Readonly<Record<string, string | undefined>>

/** The modes of the configuration file, of every file it includes, and of LoopClaw's own directories among theirs. */
function fileFindings(path: string): Finding[] {
  return loopclawConfig.audit(path).map((found) =>
    found.id === 'file-mode'
      ? { id: 'SA-001', fixable: true, path: found.path, message: `${found.path} is readable beyond its owner (mode ${found.mode.toString(8)}); it holds the model key and tokens, and should be 600` }
      : { id: 'SA-002', fixable: true, path: found.path, message: `${found.path} is open beyond its owner (mode ${found.mode.toString(8)}); it should be 700` },
  )
}

function settingFindings(env: Env): Finding[] {
  const findings: Finding[] = []
  const host = (env.LOOPCLAW_HOST ?? '').trim()
  if (host !== '' && !isLoopback(host) && env.LOOPCLAW_PUBLIC_BIND === 'yes') {
    findings.push({ id: 'SA-003', fixable: false, message: 'LOOPCLAW_HOST binds a non-loopback address with LOOPCLAW_PUBLIC_BIND=yes: the control plane is reachable from the network' })
  }
  if (env.LOOPCLAW_DM_POLICY === 'open') {
    findings.push({ id: 'SA-004', fixable: false, message: 'LOOPCLAW_DM_POLICY=open: any sender can start a turn; use pairing or an allowlist' })
  }
  if (env.LOOPCLAW_SANDBOX === 'danger-full-access') {
    findings.push({ id: 'SA-005', fixable: false, message: 'LOOPCLAW_SANDBOX=danger-full-access: the shell runs unconfined' })
  }
  return findings
}

function tokenFindings(env: Env): Finding[] {
  // The A2A peer tokens are named per peer (B-394, EC-6), so every set one is checked.
  const peerTokens = Object.keys(env).filter((variable) => variable.startsWith('LOOPCLAW_A2A_PEER_TOKEN_'))
  return ['LOOPCLAW_CONTROL_TOKEN', 'LOOPCLAW_WEBCHAT_TOKEN', 'LOOPCLAW_A2A_TOKEN', ...peerTokens]
    .filter((variable) => {
      const token = (env[variable] ?? '').trim()
      return token !== '' && token.length < MIN_TOKEN_LENGTH
    })
    .map((variable) => ({ id: 'SA-006', fixable: false, message: `${variable} is shorter than ${MIN_TOKEN_LENGTH} characters and is easy to guess; generate a longer one` }))
}

/** Findings for the file at `configurationPath(env, homeDir)` merged with `env`; throws when a named file is missing. */
export function auditConfiguration(env: Env, homeDir: string): Finding[] {
  const merged: NodeJS.ProcessEnv = { ...env }
  const path = loadConfiguration(merged, homeDir) ?? configurationPath(merged, homeDir)
  return [...fileFindings(path), ...settingFindings(merged), ...tokenFindings(merged)]
}

/**
 * Applies each fixable finding and returns the id of each one fixed; a finding without its own `path`
 * is about the configuration file at `path` or its directory.
 */
export function fixFindings(findings: readonly Finding[], path: string): string[] {
  const modeIds = { 'SA-001': 'file-mode', 'SA-002': 'directory-mode' } as const
  const defaults = { 'SA-001': path, 'SA-002': dirname(path) } as const
  const targets = findings.flatMap((finding) => {
    if (!finding.fixable || !Object.hasOwn(modeIds, finding.id)) return []
    const id = finding.id as keyof typeof modeIds
    return [{ finding, target: { id: modeIds[id], path: finding.path ?? defaults[id], mode: 0, fixable: true as const } }]
  })
  const fixed = loopclawConfig.fix(targets.map(({ target }) => target))
  return targets.filter(({ target }) => fixed.includes(target)).map(({ finding }) => finding.id)
}

/** The `security` subcommand: exit 0 when nothing is left to report, 3 when findings remain. */
export function securityCommand(
  args: readonly string[],
  io: { readonly env: NodeJS.ProcessEnv; readonly homeDir: string; readonly stdout: Writable },
): Promise<number> {
  const [verb, ...flags] = args
  if (verb !== 'audit' || flags.some((flag) => flag !== '--fix')) {
    throw new UsageError('loopclaw security: expected audit [--fix]')
  }
  const findings = auditConfiguration(io.env, io.homeDir)
  const path = configurationPath({ ...io.env }, io.homeDir)
  const fixed = flags.includes('--fix') ? fixFindings(findings, path) : []
  for (const id of fixed) io.stdout.write(`fixed ${id}\n`)
  // One id can stand for several files (the configuration and the files it includes), so what is left is read again.
  const remaining = fixed.length === 0 ? findings : auditConfiguration(io.env, io.homeDir)
  for (const finding of remaining) io.stdout.write(`${finding.id}${finding.fixable ? ' (fixable with --fix)' : ''}: ${finding.message}\n`)
  return Promise.resolve(remaining.length === 0 ? 0 : 3)
}
