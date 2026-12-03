import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, renameSync, unlinkSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { InstanceConfigError } from './errors.js'

import type { InstanceKey } from './index.js'

const KEY = /^[A-Za-z_]\w*$/

/** What `util.parseEnv` cannot read back inside double quotes, since it unescapes nothing. */
const UNWRITABLE: readonly (readonly [pattern: RegExp, kind: string])[] = [
  [/"/, 'a double quote'],
  [/\\/, 'a backslash'],
  [/[\r\n]/, 'a line break'],
]

function assertWritable(key: string, value: string): void {
  const found = UNWRITABLE.find(([pattern]) => pattern.test(value))
  if (found !== undefined) {
    throw new InstanceConfigError(
      'instance_config_unwritable_value',
      `the value of ${key} contains ${found[1]}, which the file cannot hold`,
      { variable: key },
    )
  }
}

/**
 * Refuse any entry whose value the configuration file cannot hold (a double quote, a backslash or a
 * line break), the check `write` makes, for a caller that wants it before doing anything else. Throws
 * `InstanceConfigError` (`instance_config_unwritable_value`) whose `variable` is the key; the message
 * names the key, never the value. An `undefined` value is skipped, as `write` skips it.
 *
 * @public
 */
export function assertInstanceConfigWritable(
  entries: Readonly<Record<string, string | undefined>>,
): void {
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) assertWritable(key, value)
  }
}

function ensureDirectory(dir: string, app: string): void {
  if (existsSync(dir)) {
    if (basename(dir) === app && process.platform !== 'win32') chmodSync(dir, 0o700)
    return
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
}

function renderEntries(
  keys: Readonly<Record<string, InstanceKey>>,
  entries: Readonly<Record<string, string | undefined>>,
  keep: boolean,
): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) continue
    if ((!keep && !Object.hasOwn(keys, key)) || !KEY.test(key) || key === '__proto__') {
      throw new InstanceConfigError('instance_config_unknown_key', `${key} is not a declared key`)
    }
    assertWritable(key, value)
    if (Object.hasOwn(keys, key)) runParse(key, keys[key].parse, value)
    lines.push(`${key}="${value}"`)
  }
  return `${lines.join('\n')}\n`
}

function runParse(key: string, parse: InstanceKey['parse'], value: string): void {
  if (parse === undefined) return
  try {
    parse(value)
  } catch {
    // The parser's error may quote the raw value, so it is neither attached nor read.
    throw new InstanceConfigError(
      'instance_config_invalid_value',
      `the value of ${key} was refused by its parser`,
    )
  }
}

function existsError(path: string): InstanceConfigError {
  return new InstanceConfigError(
    'instance_config_exists',
    `${path} already exists; pass force to replace it`,
  )
}

function publish(tmp: string, path: string, force: boolean): void {
  if (force) {
    renameSync(tmp, path)
    return
  }
  // link fails with EEXIST when a concurrent writer got there first.
  try {
    linkSync(tmp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw existsError(path)
    throw error
  }
  unlinkSync(tmp)
}

export async function writeInstanceConfig(
  app: string,
  keys: Readonly<Record<string, InstanceKey>>,
  path: string,
  entries: Readonly<Record<string, string | undefined>>,
  options: { force: boolean; keep?: boolean },
): Promise<void> {
  const content = renderEntries(keys, entries, options.keep === true)
  if (!options.force && existsSync(path)) throw existsError(path)
  await writeContent(app, path, content, options.force)
}

/** The variable an assignment line sets, as the reader names it (`export ` dropped), or undefined. */
function assignedName(line: string): string | undefined {
  const equals = line.indexOf('=')
  if (equals < 0) return undefined
  return line
    .slice(0, equals)
    .trim()
    .replace(/^export\s/, '')
    .trim()
}

/** Whether the quoted value of an assignment line runs past its own line. */
function opensMultiline(line: string): boolean {
  const value = line.slice(line.indexOf('=') + 1).trimStart()
  const quote = value.charAt(0)
  return (quote === '"' || quote === "'" || quote === '`') && !value.includes(quote, 1)
}

/**
 * Set one key of the main file, or remove it (`value` undefined), keeping every other line, its
 * comments and its include lines, where they are. The key's own lines are dropped and the new line
 * goes last, after every include, so it is the definition that wins. A key whose value spans several
 * lines is refused (`instance_config_multiline_value`): the file is left for a person to edit.
 * A file that does not exist is created at mode 0600. Messages name the key, never a value.
 */
export async function setInstanceConfigEntry(
  app: string,
  keys: Readonly<Record<string, InstanceKey>>,
  path: string,
  key: string,
  value: string | undefined,
  keep: boolean,
): Promise<void> {
  if ((!keep && !Object.hasOwn(keys, key)) || !KEY.test(key) || key === '__proto__')
    throw new InstanceConfigError('instance_config_unknown_key', `${key} is not a declared key`, {
      variable: key,
    })
  if (value !== undefined) {
    assertWritable(key, value)
    if (Object.hasOwn(keys, key)) runParse(key, keys[key].parse, value)
  }
  let text = ''
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n')
  const kept: string[] = []
  for (const line of lines) {
    if (assignedName(line) !== key) {
      kept.push(line)
      continue
    }
    if (opensMultiline(line))
      throw new InstanceConfigError(
        'instance_config_multiline_value',
        `${key} spans several lines in ${path}; edit it by hand`,
        { variable: key },
      )
  }
  if (value !== undefined) kept.push(`${key}="${value}"`)
  await writeContent(app, path, kept.length === 0 ? '' : `${kept.join('\n')}\n`, true)
}

/** Write `content` beside `path` at mode 0600 and move it into place, so a reader never sees half a file. */
async function writeContent(
  app: string,
  path: string,
  content: string,
  force: boolean,
): Promise<void> {
  const dir = dirname(path)
  ensureDirectory(dir, app)
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`)
  const handle = await open(tmp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(content)
      await handle.sync()
    } finally {
      await handle.close()
    }
    publish(tmp, path, force)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // temporary file already gone
    }
    throw error
  }
}
