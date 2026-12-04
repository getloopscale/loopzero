import { readFileSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { atomicWriteJson } from 'loopzero-sdk/persistence'

import { HostError } from '../host-error.js'

/** The three kinds of extension an operator switches on and off while the app runs. */
export const EXTENSION_KINDS = ['skills', 'plugins', 'mcpServers'] as const

export type ExtensionKind = (typeof EXTENSION_KINDS)[number]

/**
 * Which skills, plugins and MCP servers an operator switched off. Everything is on until it is
 * switched off, so an extension installed later starts on, as in OpenClaw.
 */
export interface ExtensionSwitches {
  /** Whether `name` of `kind` is on: true unless it was switched off. */
  isEnabled(kind: ExtensionKind, name: string): boolean
  /** The names of `kind` that are switched off, as the file holds them now. */
  disabled(kind: ExtensionKind): ReadonlySet<string>
  /** Switch `name` of `kind` on or off and keep it in the file. A save that fails changes nothing. */
  setEnabled(kind: ExtensionKind, name: string, enabled: boolean): Promise<void>
}

/** The switches file could not be read as one. Not retryable: the same file is refused the same way. */
export class ExtensionSwitchesFileError extends HostError {
  readonly file: string

  constructor(file: string, detail: string, options?: { cause?: unknown }) {
    super('invalid_extension_switches_file', `${file}: ${detail}`, options)
    this.name = 'ExtensionSwitchesFileError'
    this.file = file
  }
}

const FILE_VERSION = 1
const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700

type Disabled = Readonly<Record<ExtensionKind, ReadonlySet<string>>>

const NONE: Disabled = { skills: new Set(), plugins: new Set(), mcpServers: new Set() }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parse(file: string, text: string): Disabled {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new ExtensionSwitchesFileError(file, `is not JSON (${(error as Error).message})`)
  }
  if (!isRecord(parsed)) throw new ExtensionSwitchesFileError(file, 'is not a JSON object')
  if (parsed.version !== FILE_VERSION)
    throw new ExtensionSwitchesFileError(
      file,
      `has version ${JSON.stringify(parsed.version)}, expected ${String(FILE_VERSION)}`,
    )
  const disabled = parsed.disabled
  if (!isRecord(disabled)) throw new ExtensionSwitchesFileError(file, 'has no disabled object')
  const read = (kind: ExtensionKind): ReadonlySet<string> => {
    const names = disabled[kind] ?? []
    if (
      !Array.isArray(names) ||
      names.some((name) => typeof name !== 'string' || name.trim() === '')
    )
      throw new ExtensionSwitchesFileError(
        file,
        `disabled.${kind} must be an array of non-blank names`,
      )
    return new Set(names as string[])
  }
  return { skills: read('skills'), plugins: read('plugins'), mcpServers: read('mcpServers') }
}

/** The file's change stamp, or undefined when it does not exist. */
function stampOf(file: string): string | undefined {
  try {
    const stat = statSync(file)
    // A save renames a new file over the old one, so the inode changes with every save.
    return `${String(stat.ino)}:${String(stat.mtimeMs)}:${String(stat.size)}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new ExtensionSwitchesFileError(file, 'cannot be read', { cause: error })
  }
}

function load(file: string): Disabled {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NONE
    throw new ExtensionSwitchesFileError(file, 'cannot be read', { cause: error })
  }
  return parse(file, text)
}

/**
 * Open the switches kept in `file`, reading it now so a bad file stops the start. Every read checks
 * the file's change stamp and reads it again when another writer changed it, so the agent factories
 * of the same app, or a second process, see a switch the moment it is saved. Every change writes a
 * 0600 file beside it and renames it over the old one, one change after another. An absent file
 * switches nothing off.
 */
export function openExtensionSwitches(file: string): ExtensionSwitches {
  let state = load(file)
  let stamp = stampOf(file)
  const current = (): Disabled => {
    const now = stampOf(file)
    if (now !== stamp) {
      state = now === undefined ? NONE : load(file)
      stamp = now
    }
    return state
  }
  let chain: Promise<unknown> = Promise.resolve()
  const checkKind = (kind: string): void => {
    if (!(EXTENSION_KINDS as readonly string[]).includes(kind))
      throw new HostError(
        'invalid_extension_kind',
        `extension kind must be one of ${EXTENSION_KINDS.join(', ')}, got ${JSON.stringify(kind)}`,
      )
  }
  return {
    isEnabled: (kind, name) => {
      checkKind(kind)
      return !current()[kind].has(name)
    },
    disabled: (kind) => {
      checkKind(kind)
      return current()[kind]
    },
    setEnabled(kind, name, enabled) {
      checkKind(kind)
      if (name.trim() === '')
        return Promise.reject(
          new HostError('invalid_extension_name', 'an extension name is required'),
        )
      const done = chain.then(async () => {
        const held = current()
        const names = new Set(held[kind])
        if (enabled) names.delete(name)
        else names.add(name)
        const next: Disabled = { ...held, [kind]: names }
        await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE })
        await atomicWriteJson(
          file,
          {
            version: FILE_VERSION,
            disabled: Object.fromEntries(
              EXTENSION_KINDS.map((each) => [
                each,
                [...next[each]].sort((a, b) => a.localeCompare(b)),
              ]),
            ),
          },
          { mode: FILE_MODE },
        )
        state = next
        stamp = stampOf(file)
      })
      chain = done.catch(() => undefined)
      return done
    },
  }
}
