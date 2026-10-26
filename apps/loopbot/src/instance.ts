import { join } from 'node:path'

import { LoopBotConfigError } from './control-plane/errors.js'

/**
 * Which LoopBot this process is (B-514). With no `LOOPBOT_PROFILE` it is the instance `loopbot`
 * and nothing moves. With a profile it is `loopbot-<name>`, and every store the SDK and the app
 * write goes under the SDK's own profiles root, `<home>/.loopzero/profiles/<name>` (plan D1): the
 * overrides point `LOOPZERO_HOME`, `LOOPZERO_AUTH_HOME` and `LOOPBOT_STATE_DIR` at it, and the agent
 * works in its `workspace`, where memory, transcripts and the agent registry follow the cwd.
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

/** The settings a profile sets itself, so an explicit one beside it is refused (plan D3). */
const PROFILE_OWNED = ['LOOPZERO_HOME', 'LOOPZERO_AUTH_HOME', 'LOOPBOT_STATE_DIR'] as const

export const NO_PROFILE: LoopBotInstance = { label: 'loopbot', overrides: {} }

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
  return {
    label: `loopbot-${name}`,
    profile: name,
    directory,
    workspace: join(directory, 'workspace'),
    stateDirectory,
    overrides: { LOOPZERO_HOME: directory, LOOPZERO_AUTH_HOME: directory, LOOPBOT_STATE_DIR: stateDirectory },
  }
}
