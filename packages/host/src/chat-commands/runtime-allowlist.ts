import { readFileSync } from 'node:fs'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { isAccountId } from '../channel-accounts/accounts.js'
import { HostError } from '../host-error.js'

/**
 * The allowlist file could not be read as one, or a change named an account that is no account id.
 * Not retryable: the same file or the same account is refused the same way.
 */
export class RuntimeAllowlistError extends HostError {
  constructor(
    code: 'unreadable' | 'malformed' | 'invalid_account',
    message: string,
    options?: { cause?: unknown },
  ) {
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
 * one list per {@link AllowlistScope}. An entry belongs to one account of a platform (the bot
 * account that receives the message, `loopzero-host/channel-accounts`), or to every account when it
 * names none, as every entry written before accounts did. Keys are opaque to this store: the app
 * decides their shape (such as `platform:senderId`) and checks them before adding.
 */
export interface RuntimeAllowlist {
  /**
   * The keys of `scope`, in the order they were added: with `account`, the ones that account alone
   * admits; without, the ones every account admits.
   */
  list(scope: AllowlistScope, account?: string): readonly string[]
  /** Every key `account` admits in `scope`: the ones of every account, then its own. */
  admitted(scope: AllowlistScope, account: string): readonly string[]
  /** The accounts that hold an entry of their own, sorted. */
  accounts(): readonly string[]
  /** Whether `key` is in the list `list(scope, account)` returns. */
  has(key: string, scope: AllowlistScope, account?: string): boolean
  /**
   * Add `key` to `scope` (for `account` alone, or for every account) and save; `false` when it was
   * already there. A failed save changes nothing. An `account` that is no account id is a
   * `RuntimeAllowlistError` (`invalid_account`).
   */
  add(key: string, scope: AllowlistScope, account?: string): Promise<boolean>
  /** Remove `key` from the list `add` would have put it in, and save; `false` when it was not there. */
  remove(key: string, scope: AllowlistScope, account?: string): Promise<boolean>
  /** Grows by one on every change that was saved, so a reader can tell its copy is stale. */
  readonly revision: number
}

type Lists = Readonly<Record<AllowlistScope, readonly string[]>>

interface AllLists {
  /** The entries of every account. */
  readonly every: Lists
  readonly accounts: ReadonlyMap<string, Lists>
}

/** The file while no entry names an account: what versions before accounts read too. */
interface AllowlistFileV2 {
  readonly version: 2
  readonly dm: readonly string[]
  readonly group: readonly string[]
}

/** The file once an entry names an account. */
interface AllowlistFileV3 extends Omit<AllowlistFileV2, 'version'> {
  readonly version: 3
  readonly accounts: Readonly<Record<string, Lists>>
}

const EMPTY: Lists = { dm: [], group: [] }

const isKeyList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((key) => typeof key === 'string')

const isLists = (value: unknown): value is Lists => {
  const body = value as { dm?: unknown; group?: unknown } | null
  return typeof body === 'object' && body !== null && isKeyList(body.dm) && isKeyList(body.group)
}

const unique = (lists: Lists): Lists => ({
  dm: [...new Set(lists.dm)],
  group: [...new Set(lists.group)],
})

function readAccounts(file: string, value: unknown): Map<string, Lists> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RuntimeAllowlistError('malformed', `${file} has an "accounts" that is not an object`)
  }
  const accounts = new Map<string, Lists>()
  for (const [account, lists] of Object.entries(value)) {
    if (!isAccountId(account) || !isLists(lists)) {
      throw new RuntimeAllowlistError(
        'malformed',
        `${file} has an account entry that is not {"dm":[...],"group":[...]} under an account id`,
      )
    }
    accounts.set(account, unique(lists))
  }
  return accounts
}

function load(file: string): AllLists {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { every: EMPTY, accounts: new Map() }
    throw new RuntimeAllowlistError(
      'unreadable',
      `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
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
    accounts?: unknown
  } | null
  // Version 1 kept one list that admitted a sender everywhere, so its keys stay in both scopes.
  if (body?.version === 1 && isKeyList(body.senders)) {
    const senders = [...new Set(body.senders)]
    return { every: { dm: senders, group: senders }, accounts: new Map() }
  }
  // Version 2 had no accounts: its entries admit their sender on every account, as they did.
  if (body?.version === 2 && isLists(body)) return { every: unique(body), accounts: new Map() }
  if (body?.version === 3 && isLists(body)) {
    return {
      every: unique(body),
      accounts: readAccounts(file, (body as { accounts?: unknown }).accounts),
    }
  }
  throw new RuntimeAllowlistError(
    'malformed',
    `${file} is not an allowlist file (expected {"version":3,"dm":[...],"group":[...],"accounts":{...}}, {"version":2,"dm":[...],"group":[...]} or {"version":1,"senders":[...]})`,
  )
}

/** What the file holds: version 2 while no account has an entry, so an older reader still opens it. */
function fileBody(lists: AllLists): AllowlistFileV2 | AllowlistFileV3 {
  const accounts = [...lists.accounts]
    .filter(([, held]) => held.dm.length > 0 || held.group.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
  const { dm, group } = lists.every
  return accounts.length === 0
    ? { version: 2, dm, group }
    : { version: 3, dm, group, accounts: Object.fromEntries(accounts) }
}

function checkAccount(account: string | undefined): void {
  if (account !== undefined && !isAccountId(account)) {
    throw new RuntimeAllowlistError(
      'invalid_account',
      `"${account}" is not an account id (lowercase letters, digits and single underscores)`,
    )
  }
}

/**
 * Open the runtime allowlist kept in `file`, or an empty one when the file does not exist. A file
 * that is not an allowlist is refused with `RuntimeAllowlistError` and left as it is. A file of
 * version 1 (one list, from before scopes) is read with its keys in both scopes, and one of version
 * 2 (from before accounts) with its keys on every account, which is what they admitted. The file is
 * written as version 2 while no entry names an account and as version 3 once one does. Writes are
 * atomic, with mode 0600, one at a time in the order they were asked for.
 */
export function openRuntimeAllowlist(file: string): RuntimeAllowlist {
  let lists = load(file)
  let revision = 0
  let changes: Promise<unknown> = Promise.resolve()
  const listOf = (current: AllLists, scope: AllowlistScope, account?: string): readonly string[] =>
    (account === undefined ? current.every : (current.accounts.get(account) ?? EMPTY))[scope]
  /**
   * One change at a time: each reads the lists the previous one left, so two changes asked for
   * together never both start from the same lists. `next` returns `undefined` when nothing changes.
   */
  const change = (
    scope: AllowlistScope,
    account: string | undefined,
    next: (current: readonly string[]) => string[] | undefined,
  ): Promise<boolean> => {
    checkAccount(account)
    const run = changes.then(async () => {
      const updated = next(listOf(lists, scope, account))
      if (updated === undefined) return false
      let nextLists: AllLists
      if (account === undefined) {
        nextLists = { ...lists, every: { ...lists.every, [scope]: updated } }
      } else {
        const accounts = new Map(lists.accounts)
        accounts.set(account, { ...(lists.accounts.get(account) ?? EMPTY), [scope]: updated })
        nextLists = { ...lists, accounts }
      }
      await replaceFileAtomic(file, `${JSON.stringify(fileBody(nextLists), null, 2)}\n`, {
        mode: 0o600,
      })
      lists = nextLists
      revision += 1
      return true
    })
    changes = run.catch(() => undefined)
    return run
  }
  return {
    list: (scope, account) => [...listOf(lists, scope, account)],
    admitted: (scope, account) => [
      ...new Set([...lists.every[scope], ...listOf(lists, scope, account)]),
    ],
    accounts: () =>
      [...lists.accounts]
        .filter(([, held]) => held.dm.length > 0 || held.group.length > 0)
        .map(([account]) => account)
        .sort((a, b) => a.localeCompare(b)),
    has: (key, scope, account) => listOf(lists, scope, account).includes(key),
    add: async (key, scope, account) =>
      change(scope, account, (current) => (current.includes(key) ? undefined : [...current, key])),
    remove: async (key, scope, account) =>
      change(scope, account, (current) =>
        current.includes(key) ? current.filter((held) => held !== key) : undefined,
      ),
    get revision() {
      return revision
    },
  }
}
