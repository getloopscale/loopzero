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
 * Where an allowed sender may talk: `dm` admits their direct messages, `group` their messages in
 * the group chats the assistant is in. The two are kept apart, so allowing a sender in a group
 * never opens a direct conversation with them, and the other way round.
 */
export type AllowlistScope = 'dm' | 'group'

/** Both scopes, in the order a listing shows them. */
export const ALLOWLIST_SCOPES: readonly AllowlistScope[] = ['dm', 'group']

/**
 * Senders an owner allowed at runtime (`/allowlist add`), kept in a file so they survive a restart,
 * one list per {@link AllowlistScope}. Keys are opaque to this store: the app decides their shape
 * (such as `platform:senderId`) and checks them before adding.
 */
export interface RuntimeAllowlist {
  /** The keys of `scope`, in the order they were added. */
  list(scope: AllowlistScope): readonly string[]
  has(key: string, scope: AllowlistScope): boolean
  /** Add `key` to `scope` and save; `false` when it was already there. A failed save changes nothing. */
  add(key: string, scope: AllowlistScope): Promise<boolean>
  /** Remove `key` from `scope` and save; `false` when it was not there. A failed save changes nothing. */
  remove(key: string, scope: AllowlistScope): Promise<boolean>
  /** Grows by one on every change that was saved, so a reader can tell its copy is stale. */
  readonly revision: number
}

type Lists = Readonly<Record<AllowlistScope, readonly string[]>>

/** The file as this version writes it. */
interface AllowlistFile {
  readonly version: 2
  readonly dm: readonly string[]
  readonly group: readonly string[]
}

const isKeyList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((key) => typeof key === 'string')

function load(file: string): Lists {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { dm: [], group: [] }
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
  const body = parsed as {
    version?: unknown
    senders?: unknown
    dm?: unknown
    group?: unknown
  } | null
  // Version 1 kept one list that admitted a sender everywhere, so its keys stay in both scopes.
  if (body?.version === 1 && isKeyList(body.senders)) {
    const senders = [...new Set(body.senders)]
    return { dm: senders, group: senders }
  }
  if (body?.version === 2 && isKeyList(body.dm) && isKeyList(body.group)) {
    return { dm: [...new Set(body.dm)], group: [...new Set(body.group)] }
  }
  throw new RuntimeAllowlistError(
    'malformed',
    `${file} is not an allowlist file (expected {"version":2,"dm":[...],"group":[...]} or {"version":1,"senders":[...]})`,
  )
}

/**
 * Open the runtime allowlist kept in `file`, or an empty one when the file does not exist. A file
 * that is not an allowlist is refused with `RuntimeAllowlistError` and left as it is. A file of
 * version 1 (one list, from before scopes) is read with its keys in both scopes, which is what they
 * admitted, and is written as version 2 on the next change. Writes are atomic, with mode 0600, one
 * at a time in the order they were asked for.
 */
export function openRuntimeAllowlist(file: string): RuntimeAllowlist {
  let lists = load(file)
  let revision = 0
  let changes: Promise<unknown> = Promise.resolve()
  /**
   * One change at a time: each reads the lists the previous one left, so two changes asked for
   * together never both start from the same lists. `next` returns `undefined` when nothing changes.
   */
  const change = (
    scope: AllowlistScope,
    next: (current: readonly string[]) => string[] | undefined,
  ): Promise<boolean> => {
    const run = changes.then(async () => {
      const updated = next(lists[scope])
      if (updated === undefined) return false
      const nextLists: Lists = { ...lists, [scope]: updated }
      const body: AllowlistFile = { version: 2, dm: nextLists.dm, group: nextLists.group }
      await replaceFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
      lists = nextLists
      revision += 1
      return true
    })
    changes = run.catch(() => undefined)
    return run
  }
  return {
    list: (scope) => [...lists[scope]],
    has: (key, scope) => lists[scope].includes(key),
    add: (key, scope) =>
      change(scope, (current) => (current.includes(key) ? undefined : [...current, key])),
    remove: (key, scope) =>
      change(scope, (current) =>
        current.includes(key) ? current.filter((held) => held !== key) : undefined,
      ),
    get revision() {
      return revision
    },
  }
}
