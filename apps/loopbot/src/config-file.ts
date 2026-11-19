import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseEnv } from 'node:util'

import { replaceFileAtomic } from '@getloopscale/loopzero-sdk/persistence'

import { LoopBotConfigError } from './control-plane/errors.js'

/**
 * Where LoopBot's configuration lives and how it reaches the environment (B-374, plan D2). The
 * file holds `KEY="value"` lines; the process entry loads it before anything reads a setting, so
 * every way of starting LoopBot (the launcher, the user unit, the image) reads the same file.
 */

type Env = Readonly<Record<string, string | undefined>>

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/**
 * `LOOPBOT_CONFIG` when set, else `<XDG_CONFIG_HOME or ~/.config>/loopbot/loopbot.env`, or
 * `loopbot-<profile>.env` with `LOOPBOT_PROFILE`. The profile is read raw: `resolveInstance`
 * validates it next and refuses a bad name before anything else uses it.
 */
export function configurationPath(env: Env, homeDir: string): string {
  const explicit = nonBlank(env.LOOPBOT_CONFIG)
  if (explicit !== undefined) return explicit
  const base = nonBlank(env.XDG_CONFIG_HOME) ?? join(homeDir, '.config')
  const profile = nonBlank(env.LOOPBOT_PROFILE)
  return join(base, 'loopbot', profile === undefined ? 'loopbot.env' : `loopbot-${profile}.env`)
}

/**
 * Copy into `env` every key of the configuration file that `env` does not already hold, so a
 * variable set by the caller always wins. Returns the path read, or `undefined` when the default
 * file does not exist. A missing file that `LOOPBOT_CONFIG` names, or a file that cannot be read,
 * throws `LoopBotConfigError` naming the path; no message carries a value from the file.
 */
export function loadConfiguration(env: NodeJS.ProcessEnv, homeDir: string): string | undefined {
  const path = configurationPath(env, homeDir)
  if (!existsSync(path)) {
    if (nonBlank(env.LOOPBOT_CONFIG) !== undefined) {
      throw new LoopBotConfigError(`LOOPBOT_CONFIG: ${path} does not exist`, { variable: 'LOOPBOT_CONFIG' })
    }
    return undefined
  }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
    throw new LoopBotConfigError(`cannot read ${path}: ${code}`, { variable: 'LOOPBOT_CONFIG' })
  }
  for (const [key, value] of Object.entries(parseEnv(text))) {
    if (env[key] === undefined) env[key] = value
  }
  return path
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
      throw new LoopBotConfigError(`${key} cannot hold ${found[1]} in the configuration file`, { variable: key })
    }
  }
}

/**
 * Write `entries` as `KEY="value"` lines at mode 0600 in a directory at mode 0700: a temporary
 * file in the same directory, synced, then renamed over `path`, so a reader never sees half a
 * file. An existing file is refused without `force`, before the temporary file exists.
 */
/**
 * `ownsDirectory`: the directory is LoopBot's own (the default `<config>/loopbot`), so it is
 * narrowed to 0700 even when it already exists. Otherwise only a directory this call creates is.
 */
export async function writeConfiguration(
  path: string,
  entries: Readonly<Record<string, string>>,
  options: { readonly force: boolean; readonly ownsDirectory?: boolean },
): Promise<void> {
  // The write is asynchronous, so two calls in one process are queued per path: the second one
  // checks for the file only after the first has finished, and is refused without `force`.
  const previous = pendingWrites.get(path) ?? Promise.resolve()
  const run = previous.then(() => writeNow(path, entries, options))
  const settled = run.catch(() => undefined)
  pendingWrites.set(path, settled)
  try {
    await run
  } finally {
    if (pendingWrites.get(path) === settled) pendingWrites.delete(path)
  }
}

const pendingWrites = new Map<string, Promise<void>>()

async function writeNow(
  path: string,
  entries: Readonly<Record<string, string>>,
  options: { readonly force: boolean; readonly ownsDirectory?: boolean },
): Promise<void> {
  assertWritable(entries)
  if (existsSync(path) && !options.force) {
    throw new LoopBotConfigError(`${path} exists; pass --force to replace it`, { variable: 'LOOPBOT_CONFIG' })
  }
  const directory = dirname(path)
  // LOOPBOT_CONFIG may name a file in the home directory or in a mounted /data, whose mode is the
  // owner's and not ours to change: only LoopBot's own directory, or one created here, is narrowed.
  const created = mkdirSync(directory, { recursive: true, mode: 0o700 }) !== undefined
  if (created || options.ownsDirectory === true) chmodSync(directory, 0o700)
  const text = Object.entries(entries).map(([key, value]) => `${key}="${value}"\n`).join('')
  await replaceFileAtomic(path, text, { mode: 0o600 })
}
