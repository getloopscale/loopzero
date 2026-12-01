import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parseEnv } from 'node:util'

import { InstanceConfigIncludeError } from './errors.js'

/**
 * Include lines in an instance file. A line `include "<path>"` reads another file of the same
 * format in its place: a relative path resolves against the directory of the file holding the
 * line, includes nest up to `MAX_INCLUDE_DEPTH` levels below the main file, and a file that
 * includes one of its own ancestors is refused. Lines are applied in order and a later definition
 * of a key replaces an earlier one, whether it comes from the including file or an included one.
 */
export const MAX_INCLUDE_DEPTH = 10

const DIRECTIVE_WORD = 'include'
const KEY_NAME = /^[\w.-]+$/
const QUOTES = new Set(['"', "'", '`'])

type LineKind =
  | { readonly kind: 'text' }
  | { readonly kind: 'include'; readonly target: string }
  | { readonly kind: 'malformed' }

/** Whether `line` is an include line (`include "<path>"`, an optional `# comment` after it), and its path. */
function classify(line: string): LineKind {
  const trimmed = line.trimStart()
  const rest = trimmed.slice(DIRECTIVE_WORD.length)
  if (!trimmed.startsWith(DIRECTIVE_WORD) || (rest !== '' && rest.trimStart() === rest)) {
    return { kind: 'text' }
  }
  const body = rest.trim()
  const close = body.indexOf('"', 1)
  if (!body.startsWith('"') || close <= 1) return { kind: 'malformed' }
  const target = body.slice(1, close)
  const after = body.slice(close + 1).trim()
  if (target.includes('\0') || (after !== '' && !after.startsWith('#')))
    return { kind: 'malformed' }
  return { kind: 'include', target }
}

/**
 * The quote of an assignment whose quoted value does not close on its own line. `parseEnv` reads
 * on to the closing quote, so the lines in between belong to the value and are never include lines.
 */
function openQuoteOf(line: string): string | undefined {
  const equals = line.indexOf('=')
  if (equals < 0) return undefined
  const name = line
    .slice(0, equals)
    .trim()
    .replace(/^export\s/, '')
    .trim()
  const value = line.slice(equals + 1).trimStart()
  const quote = value.charAt(0)
  if (!KEY_NAME.test(name) || !QUOTES.has(quote)) return undefined
  return value.includes(quote, 1) ? undefined : quote
}

export interface InstanceFileContent {
  /** Every key the file and its includes define, the last definition winning. */
  readonly values: Record<string, string>
  /** The absolute path of each file read, the main file first, each listed once. */
  readonly files: readonly string[]
}

interface Origin {
  readonly file: string
  readonly line: number
  readonly target: string
}

/**
 * Reads `path` and every file it includes. Errors reading the main file itself are the raw
 * `fs` error, so the caller decides what a missing main file means; every include problem is an
 * `InstanceConfigIncludeError` naming the file and line of the include. `files`, when given,
 * receives each path as it is reached, so a caller keeps the list even when the read throws.
 */
export function readInstanceFile(path: string, files: string[] = []): InstanceFileContent {
  const values: Record<string, string> = {}
  expand(resolve(path), [], values, files, undefined)
  return { values, files }
}

function expand(
  path: string,
  chain: readonly string[],
  values: Record<string, string>,
  files: string[],
  origin: Origin | undefined,
): void {
  if (origin !== undefined) {
    if (chain.includes(path)) {
      const cycle = [...chain.slice(chain.indexOf(path)), path]
      throw new InstanceConfigIncludeError(
        'instance_config_include_cycle',
        `${origin.file}:${origin.line}: include "${origin.target}" forms a cycle: ${cycle.join(' -> ')}`,
        { file: origin.file, line: origin.line, chain: cycle },
      )
    }
    if (chain.length > MAX_INCLUDE_DEPTH) {
      throw new InstanceConfigIncludeError(
        'instance_config_include_too_deep',
        `${origin.file}:${origin.line}: include "${origin.target}" is nested more than ${MAX_INCLUDE_DEPTH} levels below ${chain[0]}`,
        { file: origin.file, line: origin.line, chain: [...chain, path] },
      )
    }
  }
  if (!files.includes(path)) files.push(path)
  const text = read(path, origin)
  const lines = text.split(/\r?\n/)
  let segment: string[] = []
  const flush = (): void => {
    if (segment.length === 0) return
    for (const [key, value] of Object.entries(parseEnv(segment.join('\n')))) {
      if (value !== undefined) values[key] = value
    }
    segment = []
  }
  let openQuote: string | undefined
  for (const [index, line] of lines.entries()) {
    if (openQuote !== undefined) {
      segment.push(line)
      if (line.includes(openQuote)) openQuote = undefined
      continue
    }
    const kind = classify(line)
    if (kind.kind === 'text') {
      segment.push(line)
      openQuote = openQuoteOf(line)
      continue
    }
    const at = { file: path, line: index + 1 }
    if (kind.kind === 'malformed') {
      // The line is not echoed: a malformed line may hold a value.
      throw new InstanceConfigIncludeError(
        'instance_config_include_bad_directive',
        `${path}:${at.line}: an include line must read include "<path>"`,
        at,
      )
    }
    flush()
    const included = isAbsolute(kind.target) ? kind.target : resolve(dirname(path), kind.target)
    expand(resolve(included), [...chain, path], values, files, { ...at, target: kind.target })
  }
  flush()
}

function read(path: string, origin: Origin | undefined): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (origin === undefined) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new InstanceConfigIncludeError(
        'instance_config_include_missing',
        `${origin.file}:${origin.line}: include "${origin.target}" names a file that does not exist: ${path}`,
        { file: origin.file, line: origin.line, cause: error },
      )
    }
    throw new InstanceConfigIncludeError(
      'instance_config_include_unreadable',
      `${origin.file}:${origin.line}: cannot read the included file ${path}: ${code ?? 'unknown error'}`,
      { file: origin.file, line: origin.line, cause: error },
    )
  }
}
