import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { atomicWriteJson } from 'loopzero-sdk/persistence'

import { SessionStateFileError } from './session-error.js'

const FILE_VERSION = 1
const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700

/** Records kept by key in one JSON file; reads are synchronous over the loaded state, writes are saved in order. */
export interface JsonRecords<T> {
  get(key: string): T | undefined
  list(): T[]
  /** Store `value` under `key`; a save that fails changes nothing in memory. */
  set(key: string, value: T): Promise<void>
  /** Remove `key`; `false` when it was not held. */
  delete(key: string): Promise<boolean>
}

/**
 * Open `file` as records of `kind`, reading it synchronously so an app can refuse its start on a bad
 * file before it installs anything. An absent file holds no record. Every change writes a 0600 file
 * beside it and renames it over the old one, one change after another, so the file is always whole.
 */
export function openJsonRecords<T>(
  file: string,
  kind: string,
  readRecord: (raw: unknown, fail: (detail: string) => never) => T,
  keyOf: (record: T) => string,
): JsonRecords<T> {
  let records = new Map<string, T>()
  for (const record of load(file, kind, readRecord)) records.set(keyOf(record), record)
  let chain: Promise<unknown> = Promise.resolve()
  const change = <R>(mutation: (next: Map<string, T>) => R): Promise<R> => {
    const done = chain.then(async () => {
      const next = new Map(records)
      const result = mutation(next)
      await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE })
      await atomicWriteJson(
        file,
        { version: FILE_VERSION, [kind]: [...next.values()] },
        { mode: FILE_MODE },
      )
      records = next
      return result
    })
    chain = done.catch(() => undefined)
    return done
  }
  return {
    get: (key) => records.get(key),
    list: () => [...records.values()],
    set: (key, value) =>
      change((next) => {
        next.set(key, value)
      }),
    delete: (key) => change((next) => next.delete(key)),
  }
}

function load<T>(
  file: string,
  kind: string,
  readRecord: (raw: unknown, fail: (detail: string) => never) => T,
): T[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new SessionStateFileError(file, 'cannot be read', { cause: error })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new SessionStateFileError(file, `is not JSON (${(error as Error).message})`)
  }
  if (!isRecord(parsed)) throw new SessionStateFileError(file, 'is not a JSON object')
  if (parsed.version !== FILE_VERSION) {
    throw new SessionStateFileError(
      file,
      `has version ${JSON.stringify(parsed.version)}, expected ${String(FILE_VERSION)}`,
    )
  }
  const list = parsed[kind]
  if (!Array.isArray(list)) throw new SessionStateFileError(file, `has no ${kind} array`)
  return list.map((raw, index) =>
    readRecord(raw, (detail) => {
      throw new SessionStateFileError(file, `${kind} entry ${String(index)} ${detail}`)
    }),
  )
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}
