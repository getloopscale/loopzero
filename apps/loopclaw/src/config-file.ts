import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { InstanceConfigError, defineInstanceConfig } from 'loopzero-host/instance-config'
import { withFileLock } from 'loopzero-sdk/persistence'

import { LoopClawConfigError } from './control-plane/errors.js'

/**
 * LoopClaw's configuration file (B-374, plan D2), declared once with `defineInstanceConfig`: the
 * path, the load into the environment, the write, the reload, onboarding and the audit all run on
 * the package. The file holds `KEY="value"` lines; the process entry loads it before anything reads
 * a setting. `undeclared: 'keep'` because peer tokens and provider credentials are named per use.
 */

/** The settings read per agent: a change to one applies to the next session or turn without a restart. */
export const HOT_KEYS = ['LOOPCLAW_MODEL', 'LOOPCLAW_MODEL_FALLBACK', 'LOOPCLAW_MODEL_KEYS', 'LOOPCLAW_THINKING', 'LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'] as const

export const loopclawConfig = defineInstanceConfig({
  app: 'loopclaw',
  undeclared: 'keep',
  keys: {
    LOOPCLAW_MODEL: { hot: true },
    LOOPCLAW_MODEL_FALLBACK: { hot: true },
    LOOPCLAW_MODEL_KEYS: { hot: true, secret: true },
    LOOPCLAW_THINKING: { hot: true },
    LOOPZERO_API_KEY: { hot: true, secret: true },
    OPENROUTER_API_KEY: { hot: true, secret: true },
    LOOPCLAW_PORT: {},
    LOOPCLAW_OWNERS: {},
    LOOPCLAW_WORKSPACE: {},
    LOOPCLAW_STATE_DIR: {},
    LOOPCLAW_CONTROL_TOKEN: { secret: true, generate: () => randomBytes(24).toString('hex') },
  },
})

/** LoopClaw's wording for what the package refuses; no message carries a value from the file. */
export function asConfigError(error: unknown, path?: string): unknown {
  if (!(error instanceof InstanceConfigError)) return error
  const code = (error.cause as NodeJS.ErrnoException | undefined)?.code ?? 'unknown error'
  switch (error.code) {
    case 'instance_config_missing':
      return new LoopClawConfigError(`LOOPCLAW_CONFIG: ${path ?? ''} does not exist`, { variable: 'LOOPCLAW_CONFIG' })
    case 'instance_config_unreadable':
      return new LoopClawConfigError(`cannot read ${path ?? ''}: ${code}`, { variable: 'LOOPCLAW_CONFIG' })
    case 'instance_config_exists':
      return new LoopClawConfigError(`${path ?? ''} exists; pass --force to replace it`, { variable: 'LOOPCLAW_CONFIG' })
    default:
      return new LoopClawConfigError(error.message, error.variable === undefined ? {} : { variable: error.variable })
  }
}

/** A value of only spaces counts as unset, and the others are read trimmed, as the file has always been located. */
function trimmed(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const view = { ...env }
  for (const name of ['LOOPCLAW_CONFIG', 'XDG_CONFIG_HOME', 'LOOPCLAW_PROFILE']) {
    const value = env[name]?.trim()
    if (value === undefined || value === '') delete view[name]
    else view[name] = value
  }
  return view
}

/** `LOOPCLAW_CONFIG` when set, else `<XDG_CONFIG_HOME or ~/.config>/loopclaw/loopclaw.env`, or `loopclaw-<profile>.env`. */
export function configurationPath(env: NodeJS.ProcessEnv, homeDir: string): string {
  try {
    return loopclawConfig.path(trimmed(env), homeDir)
  } catch (error) {
    throw asConfigError(error)
  }
}

/**
 * The files the configuration at `path` includes with `include "<path>"` lines (OC-93), nested
 * ones too, as absolute paths in the order they are read; the configuration file itself is not
 * listed. Empty when the file does not exist. An include that cannot be followed throws
 * `LoopClawConfigError` naming the file and line.
 */
export function includedConfigurationFiles(path: string): string[] {
  try {
    return loopclawConfig.files(path).slice(1)
  } catch (error) {
    throw asConfigError(error, path)
  }
}

/**
 * Copy into `env` every key of the configuration file that `env` does not already hold, so a
 * variable set by the caller always wins. Returns the path read, or `undefined` when the default
 * file does not exist. A missing file that `LOOPCLAW_CONFIG` names, or a file that cannot be read,
 * throws `LoopClawConfigError` naming the path.
 */
export function loadConfiguration(env: NodeJS.ProcessEnv, homeDir: string): string | undefined {
  for (const name of ['LOOPCLAW_CONFIG', 'XDG_CONFIG_HOME', 'LOOPCLAW_PROFILE']) {
    if (env[name] !== undefined && env[name].trim() === '') delete env[name]
  }
  try {
    return loopclawConfig.load(env, homeDir)
  } catch (error) {
    throw asConfigError(error, configurationPath(env, homeDir))
  }
}

/** What `util.parseEnv` cannot read back inside double quotes, since it unescapes nothing. */
const UNWRITABLE: ReadonlyArray<readonly [RegExp, string]> = [
  [/"/, 'a double quote'],
  [/\\/, 'a backslash'],
  [/[\r\n]/, 'a line break'],
]

/**
 * Refuse any entry whose value the file cannot hold, naming the setting and the character class,
 * never the value, which may be the model key.
 */
export function assertWritable(entries: Readonly<Record<string, string>>): void {
  for (const [key, value] of Object.entries(entries)) {
    const found = UNWRITABLE.find(([pattern]) => pattern.test(value))
    if (found !== undefined) {
      throw new LoopClawConfigError(`${key} cannot hold ${found[1]} in the configuration file`, { variable: key })
    }
  }
}

/**
 * Write `entries` as `KEY="value"` lines at mode 0600 (a temporary file, then a link or rename, so a
 * reader never sees half a file). An existing file is refused without `force`.
 */
export async function writeConfiguration(path: string, entries: Readonly<Record<string, string>>, options: { readonly force: boolean }): Promise<void> {
  assertWritable(entries)
  // Two calls, in this process or another, are locked per path, so the second checks for the file only
  // after the first has finished and is the one refused without `force`. The lock file sits beside the
  // target, so the directory exists first.
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    await withFileLock(resolve(path), () => loopclawConfig.write(path, entries, options))
  } catch (error) {
    throw asConfigError(error, path)
  }
}
