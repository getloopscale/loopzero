import { chmodSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { acquireInstanceLock } from '@getloopscale/loopzero-sdk/persistence'
import type { InstanceLock } from '@getloopscale/loopzero-sdk/persistence'

import { LoopBotConfigError } from './control-plane/errors.js'

/**
 * Which LoopBot this process is (B-514). With no `LOOPBOT_PROFILE` it is the instance `loopbot`
 * and nothing moves. With a profile it is `loopbot-<name>`, and every store the SDK and the app
 * write goes under the SDK's own profiles root, `<home>/.loopzero/profiles/<name>` (plan D1): the
 * overrides point `LOOPZERO_HOME`, `LOOPZERO_AUTH_HOME` and `LOOPBOT_STATE_DIR` at it, and
 * `LOOPBOT_WORKSPACE` at its `workspace`, where every agent works and the chat sessions keep their
 * transcripts and `sessions.json`: memory, transcripts and the agent registry follow the cwd.
 */
export interface LoopBotInstance {
  /** `loopbot-<name>`, or `loopbot` with no profile. */
  readonly label: string
  readonly profile?: string
  readonly directory?: string
  readonly workspace?: string
  readonly stateDirectory?: string
  /** The environment the process entry writes before the first agent exists; empty with no profile. */
  readonly overrides: Readonly<Record<string, string>>
}

const PROFILE_PATTERN = /^[a-z0-9][a-z0-9-]{0,15}$/

/**
 * The settings a profile sets itself, so an explicit one beside it is refused (plan D3).
 * `LOOPBOT_WORKSPACE` is one (B-378): it holds the chat transcripts and `sessions.json`, so two
 * profiles given one workspace would share and overwrite each other's conversations.
 */
const PROFILE_OWNED = ['LOOPZERO_HOME', 'LOOPZERO_AUTH_HOME', 'LOOPBOT_STATE_DIR', 'LOOPBOT_WORKSPACE'] as const

export const NO_PROFILE: LoopBotInstance = { label: 'loopbot', overrides: {} }

/** The first line a start writes, naming the instance and where its state lives. */
export function startLine(instance: LoopBotInstance): string {
  return instance.directory === undefined
    ? 'loopbot: instance started, no profile'
    : `${instance.label}: instance started, profile directory ${instance.directory}`
}

type Env = Readonly<Record<string, string | undefined>>

/**
 * The instance `env` names. A name outside the pattern, then a profile beside an explicit home
 * variable, stops the start with `LoopBotConfigError`; neither message carries a value, since a
 * refused name may be a path the operator did not mean to print.
 */
export function resolveInstance(env: Env, options: { readonly homeDir: string }): LoopBotInstance {
  const name = (env.LOOPBOT_PROFILE ?? '').trim()
  if (name === '') return NO_PROFILE
  if (!PROFILE_PATTERN.test(name)) {
    throw new LoopBotConfigError(`LOOPBOT_PROFILE must match ${PROFILE_PATTERN.source}`, { variable: 'LOOPBOT_PROFILE' })
  }
  const conflicts = PROFILE_OWNED.filter((variable) => (env[variable] ?? '').trim() !== '')
  if (conflicts.length > 0) {
    throw new LoopBotConfigError(`LOOPBOT_PROFILE cannot be combined with ${conflicts.join(', ')}: unset them or the profile`, {
      variable: 'LOOPBOT_PROFILE',
    })
  }
  const directory = join(options.homeDir, '.loopzero', 'profiles', name)
  const stateDirectory = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  return {
    label: `loopbot-${name}`,
    profile: name,
    directory,
    workspace,
    stateDirectory,
    overrides: { LOOPZERO_HOME: directory, LOOPZERO_AUTH_HOME: directory, LOOPBOT_STATE_DIR: stateDirectory, LOOPBOT_WORKSPACE: workspace },
  }
}

/**
 * Put `instance` into effect: its three directories exist at mode 0700 (one that already existed
 * at another mode is tightened; what it holds is never read or removed), then its overrides are
 * written into `env`. The no-profile instance changes nothing. A directory that cannot be created
 * stops the start with `LoopBotConfigError` naming the path and the code, before `env` changes.
 */
export function applyInstance(instance: LoopBotInstance, env: NodeJS.ProcessEnv): void {
  const { directory, workspace, stateDirectory } = instance
  if (directory === undefined || workspace === undefined || stateDirectory === undefined) return
  for (const path of [directory, workspace, stateDirectory]) {
    try {
      mkdirSync(path, { recursive: true, mode: 0o700 })
      chmodSync(path, 0o700)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
      throw new LoopBotConfigError(`LOOPBOT_PROFILE: cannot create ${path}: ${code}`, { variable: 'LOOPBOT_PROFILE' })
    }
  }
  Object.assign(env, instance.overrides)
}

/**
 * Take `<stateDir>.instance.lock` through the SDK's `acquireInstanceLock` (FR-010), the lock a start,
 * a backup and a restore share. Creates only the lock's parent directory, at 0700, as before.
 */
export async function takeInstanceLock(stateDir: string): Promise<InstanceLock> {
  mkdirSync(dirname(resolve(stateDir)), { recursive: true, mode: 0o700 })
  return acquireInstanceLock(stateDir)
}

/** Where the start's lock goes: the instance's state directory, or `undefined` with none (no lock). */
function stateDirOf(instance: LoopBotInstance, env: NodeJS.ProcessEnv): string | undefined {
  const dir = instance.stateDirectory ?? env.LOOPBOT_STATE_DIR?.trim()
  return dir === undefined || dir === '' ? undefined : dir
}

/**
 * The start's half of FR-010: take the instance lock, then put the instance into effect. The lock
 * comes BEFORE `applyInstance` creates the targets, so a start refused by a restore's lock leaves an
 * absent target absent. An instance with no state directory has nothing to protect and takes none.
 * Returns the lock, or `undefined` when none was taken.
 */
export async function claimInstance(
  instance: LoopBotInstance,
  env: NodeJS.ProcessEnv,
  hooks: { readonly beforeLock?: () => void } = {},
): Promise<InstanceLock | undefined> {
  const stateDir = stateDirOf(instance, env)
  hooks.beforeLock?.()
  const lock = stateDir === undefined ? undefined : await takeInstanceLock(stateDir)
  try {
    applyInstance(instance, env)
  } catch (error) {
    await lock?.release()
    throw error
  }
  return lock
}

/**
 * Remove the lock file synchronously, for the `exit` event (which allows no await), but only while
 * the claim still names this process: a file the SDK's takeover gave to another process stays.
 */
export function removeOwnLockSync(lockPath: string): void {
  try {
    const claim = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown }
    if (claim.pid === process.pid) rmSync(lockPath, { force: true })
  } catch {
    // Absent or unreadable: nothing of this process's to remove.
  }
}
