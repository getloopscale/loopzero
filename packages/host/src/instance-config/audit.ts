import { chmodSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

import { InstanceConfigError } from './errors.js'
import { instanceConfigFiles } from './load.js'

import type { AuditFinding } from './index.js'

function modeOf(path: string): number | undefined {
  try {
    return statSync(path).mode & 0o777
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new InstanceConfigError(
      'instance_config_audit_failed',
      `cannot inspect ${path}: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}`,
      { cause: error },
    )
  }
}

/**
 * The mode checks of the main file, applied to the main file and to every file it includes: a file
 * readable beyond its owner, and a directory named after the app open beyond its owner. A missing
 * main file has no findings; an include that cannot be followed throws `InstanceConfigIncludeError`.
 */
export function auditInstanceConfig(app: string, path: string): AuditFinding[] {
  if (process.platform === 'win32') return []
  const findings: AuditFinding[] = []
  const directories = new Map<string, string>()
  const included = instanceConfigFiles(path)
  // The main file is reported under the path it was given, its includes under their absolute paths.
  const files = included.length === 0 ? [path] : [path, ...included.slice(1)]
  for (const file of files) {
    const fileMode = modeOf(file)
    if (fileMode !== undefined && (fileMode & 0o077) !== 0) {
      findings.push({ id: 'file-mode', path: file, mode: fileMode, fixable: true })
    }
    if (!directories.has(resolve(dirname(file))))
      directories.set(resolve(dirname(file)), dirname(file))
  }
  for (const dir of directories.values()) {
    const dirMode = basename(dir) === app ? modeOf(dir) : undefined
    if (dirMode !== undefined && (dirMode & 0o077) !== 0) {
      findings.push({ id: 'directory-mode', path: dir, mode: dirMode, fixable: true })
    }
  }
  return findings
}

/** Applies chmod to each finding; returns the findings that were fixed. */
export function fixInstanceConfig(findings: readonly AuditFinding[]): AuditFinding[] {
  const fixed: AuditFinding[] = []
  for (const finding of findings) {
    try {
      chmodSync(finding.path, finding.id === 'file-mode' ? 0o600 : 0o700)
      fixed.push(finding)
    } catch {
      // leave it unfixed
    }
  }
  return fixed
}
