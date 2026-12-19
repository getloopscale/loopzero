/**
 * `state.dir` and `auth.dir` from `loopzero.config.ts`, handed to `loopzero-sdk` through the variables
 * it reads.
 *
 * The SDK resolves the runtime state directory from `LOOPZERO_STATE_DIR` and the credential store from
 * `LOOPZERO_AUTH_HOME`, on every call. `loadConfig` calls this before it returns, so every command
 * that loads the config has the variables set before an agent, a store or a login resolves a path.
 *
 * Precedence: an environment value the process was started with wins over the config. The config is
 * the project's default; the environment is the operator's decision for this run (a container, a CI
 * job). A value this module set itself is not "explicit", so a config that changes while a dev server
 * runs is followed.
 */
import { resolve } from 'node:path'

import type { LoopZeroConfig } from './schema.js'

type Env = Record<string, string | undefined>

/** The variable each config key feeds. */
const VARIABLES = {
  state: 'LOOPZERO_STATE_DIR',
  auth: 'LOOPZERO_AUTH_HOME',
} as const

/** What this module last wrote to each variable, so a later config can replace its own value. */
const applied = new Map<string, string>()

/**
 * Export `state.dir` to `LOOPZERO_STATE_DIR` and `auth.dir` to `LOOPZERO_AUTH_HOME`, each resolved
 * against `projectRoot`, unless the variable already holds a value this module did not set.
 */
export function applyConfiguredDirectories(
  config: Pick<Partial<LoopZeroConfig>, 'state' | 'auth'>,
  projectRoot: string,
  env: Env = process.env,
): void {
  for (const key of ['state', 'auth'] as const) {
    const dir = config[key]?.dir
    if (dir === undefined) continue
    const name = VARIABLES[key]
    const current = env[name]?.trim()
    const explicit = current !== undefined && current.length > 0 && applied.get(name) !== current
    if (explicit) continue
    const value = resolve(projectRoot, dir)
    env[name] = value
    applied.set(name, value)
  }
}
