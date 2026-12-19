/**
 * Where runtime state lives, resolved the way `loopzero-sdk/persistence` resolves it.
 *
 * `loopzero-sdk` 0.15.0 exports `userRoot()` and `stateRoot(cwd)` with these exact signatures and
 * semantics. The workspace still runs on 0.8.0, which has neither, so this module mirrors them.
 * When the workspace moves to 0.15.0 or later, delete this file and import both functions from
 * `loopzero-sdk/persistence` in its callers; nothing else changes.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A set, non-blank variable, trimmed; a blank one counts as unset. */
function directoryFromEnv(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value !== undefined && value.length > 0 ? value : undefined
}

function userHome(): string {
  const fromEnv =
    process.platform === 'win32' ? process.env.USERPROFILE?.trim() : process.env.HOME?.trim()
  return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : homedir()
}

/** The user level: `LOOPZERO_HOME`, else `<home>/.loopzero`. */
export function userRoot(): string {
  return directoryFromEnv('LOOPZERO_HOME') ?? join(userHome(), '.loopzero')
}

/**
 * One project's runtime state: `LOOPZERO_STATE_DIR`, else
 * `<user root>/projects/<cwd with every non-alphanumeric character replaced by "-">`.
 */
export function stateRoot(cwd: string): string {
  return (
    directoryFromEnv('LOOPZERO_STATE_DIR') ??
    join(userRoot(), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  )
}
