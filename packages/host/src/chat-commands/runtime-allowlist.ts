import { readFileSync } from 'node:fs'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { HostError } from '../host-error.js'

/** The allowlist file could not be read as one. Not retryable: the same file is refused the same way. */
export class RuntimeAllowlistError extends HostError {
  constructor(code: 'unreadable' | 'malformed', message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'RuntimeAllowlistError'
  }
}

/**
 * Senders an owner allowed at runtime (`/allowlist add`), kept in a file so they survive a restart.
 * Keys are opaque to this store: the app decides their shape (such as `platform:senderId`) and
 * checks them before adding.
 */
export interface RuntimeAllowlist {
  /** The keys, in the order they were added. */
  list(): readonly string[]
  has(key: string): boolean
  /** Add `key` and save; `false` when it was already there. A failed save changes nothing. */
  add(key: string): Promise<boolean>
  /** Remove `key` and save; `false` when it was not there. A failed save changes nothing. */
  remove(key: string): Promise<boolean>
  /** Grows by one on every change that was saved, so a reader can tell its copy is stale. */
  readonly revision: number
}

interface AllowlistFile {
  readonly version: 1
  readonly senders: readonly string[]
}

function load(file: string): string[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new RuntimeAllowlistError(
      'unreadable',
      `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      {
        cause: error,
      },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new RuntimeAllowlistError(
      'malformed',
      `${file} is not JSON; move it aside to start an empty allowlist`,
      { cause: error },
    )
  }
  const senders = (parsed as Partial<AllowlistFile> | null)?.senders
  if (
    (parsed as Partial<AllowlistFile> | null)?.version !== 1 ||
    !Array.isArray(senders) ||
    !senders.every((key) => typeof key === 'string')
  ) {
    throw new RuntimeAllowlistError(
      'malformed',
      `${file} is not an allowlist file (expected {"version":1,"senders":[...]})`,
    )
  }
  return [...new Set(senders)]
}

/**
 * Open the runtime allowlist kept in `file`, or an empty one when the file does not exist. A file
 * that is not an allowlist is refused with `RuntimeAllowlistError` and left as it is. Writes are
 * atomic, with mode 0600, one at a time in the order they were asked for.
 */
export function openRuntimeAllowlist(file: string): RuntimeAllowlist {
  let senders = load(file)
  let revision = 0
  let changes: Promise<unknown> = Promise.resolve()
  /**
   * One change at a time: each reads the list the previous one left, so two changes asked for
   * together never both start from the same list. `next` returns `undefined` when nothing changes.
   */
  const change = (next: (current: readonly string[]) => string[] | undefined): Promise<boolean> => {
    const run = changes.then(async () => {
      const updated = next(senders)
      if (updated === undefined) return false
      const body: AllowlistFile = { version: 1, senders: updated }
      await replaceFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
      senders = updated
      revision += 1
      return true
    })
    changes = run.catch(() => undefined)
    return run
  }
  return {
    list: () => [...senders],
    has: (key) => senders.includes(key),
    add: (key) => change((current) => (current.includes(key) ? undefined : [...current, key])),
    remove: (key) =>
      change((current) =>
        current.includes(key) ? current.filter((held) => held !== key) : undefined,
      ),
    get revision() {
      return revision
    },
  }
}
