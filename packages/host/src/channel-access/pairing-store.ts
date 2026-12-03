import { randomInt } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { senderKey } from 'loopzero-gateway'
import type { PairingStore } from 'loopzero-gateway'
import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { DEFAULT_ACCOUNT, isAccountId } from '../channel-accounts/accounts.js'
import { HostError } from '../host-error.js'

/**
 * The pairing file could not be read as one, or a change named an account that is no account id.
 * Not retryable: the same file or the same account is refused the same way.
 */
export class PairingStoreError extends HostError {
  constructor(
    code: 'unreadable' | 'malformed' | 'invalid_account',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'PairingStoreError'
  }
}

/** The pairings of one platform on one account, as `paired` lists them. */
export interface AccountPairings {
  /** `platform:senderId` keys paired before accounts, which admit their sender on every account. */
  readonly every: readonly string[]
  /** The keys paired on this account alone. */
  readonly own: readonly string[]
}

/**
 * The gateway's pairing store with one list per bot account, as OpenClaw keeps its pairing store
 * per account. The methods of `PairingStore` act on the default account; {@link forAccount} gives
 * the same store seen from another one, which is what the access hook of that account reads.
 */
export interface AccountPairingStore extends PairingStore {
  /**
   * A six-digit code for the sender on `account` (default: the default account); the same code
   * while one is pending for that sender and account. A code lives one hour, in memory.
   */
  issue(platform: string, senderId: string, account?: string): string
  /** Pair the sender on the account their code was issued for, wherever the code is approved. */
  approve(code: string): ReturnType<PairingStore['approve']>
  /** Whether the sender is paired on `account` (default: the default account) or on every account. */
  isPaired(platform: string, senderId: string, account?: string): boolean
  /** This store as `account` sees it: codes are issued for it and pairings checked on it. */
  forAccount(account: string): PairingStore
  /** Pair the sender on `account` without a code, and save; `false` when they already were. */
  pair(platform: string, senderId: string, account: string): Promise<boolean>
  /**
   * Remove the sender's pairing on `account`, and save. On the default account a pairing kept for
   * every account is removed too (`removedEvery`), as OpenClaw removes its legacy entry there.
   */
  unpair(
    platform: string,
    senderId: string,
    account: string,
  ): Promise<{ readonly removed: boolean; readonly removedEvery: boolean }>
  /** The pairings of `platform` that hold on `account`. */
  paired(platform: string, account: string): AccountPairings
  /** Grows by one on every change that was saved. */
  readonly revision: number
}

export interface AccountPairingStoreOptions {
  /** The folder of `pairing.json`, made with mode 0700 when missing. */
  readonly dir: string
  /** Default: `Date.now`. */
  readonly clock?: () => number
}

/** The file name the gateway's `createFilePairingStore` uses, so both read the same pairings. */
const PAIRING_FILE = 'pairing.json'
const CODE_TTL_MS = 3_600_000

interface Pairings {
  /** Keys of every account: what the gateway's store writes, and reads. */
  readonly every: ReadonlySet<string>
  readonly accounts: ReadonlyMap<string, ReadonlySet<string>>
}

interface PendingCode {
  readonly platform: string
  readonly senderId: string
  readonly account: string
  readonly expires: number
}

const isKeyList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((key) => typeof key === 'string')

function load(file: string): Pairings {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { every: new Set(), accounts: new Map() }
    throw new PairingStoreError(
      'unreadable',
      `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new PairingStoreError('malformed', `${file} is not JSON; fix or move it aside`, {
      cause: error,
    })
  }
  const body = parsed as { paired?: unknown; accounts?: unknown } | null
  if (body === null || typeof body !== 'object' || !isKeyList(body.paired)) {
    throw new PairingStoreError(
      'malformed',
      `${file} is not a pairing file (expected {"paired":[...],"accounts":{"<account>":[...]}})`,
    )
  }
  const accounts = new Map<string, ReadonlySet<string>>()
  if (body.accounts !== undefined) {
    if (typeof body.accounts !== 'object' || body.accounts === null || Array.isArray(body.accounts))
      throw new PairingStoreError('malformed', `${file} has an "accounts" that is not an object`)
    for (const [account, keys] of Object.entries(body.accounts)) {
      if (!isAccountId(account) || !isKeyList(keys)) {
        throw new PairingStoreError(
          'malformed',
          `${file} has an account entry that is not a list of keys under an account id`,
        )
      }
      accounts.set(account, new Set(keys))
    }
  }
  return { every: new Set(body.paired), accounts }
}

const sorted = (keys: Iterable<string>): string[] => [...keys].sort((a, b) => a.localeCompare(b))

/** `paired` stays the gateway's list, so its store still opens the file; `accounts` only when one holds a key. */
function fileBody(pairings: Pairings): string {
  const accounts = [...pairings.accounts]
    .filter(([, keys]) => keys.size > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([account, keys]) => [account, sorted(keys)] as const)
  const body = {
    paired: sorted(pairings.every),
    ...(accounts.length === 0 ? {} : { accounts: Object.fromEntries(accounts) }),
  }
  return `${JSON.stringify(body)}\n`
}

function checkAccount(account: string): void {
  if (!isAccountId(account)) {
    throw new PairingStoreError(
      'invalid_account',
      `"${account}" is not an account id (lowercase letters, digits and single underscores)`,
    )
  }
}

/**
 * Open the pairing store kept in `<dir>/pairing.json`, the file the gateway's
 * `createFilePairingStore` keeps. Its `paired` keys were approved before accounts, so they admit
 * their sender on every account, as they did; a pairing made here belongs to the account it was
 * made for, under `accounts`. A file that is not a pairing file is refused with
 * {@link PairingStoreError} and left as it is. Writes are atomic, with mode 0600, one at a time.
 */
export function openAccountPairingStore(options: AccountPairingStoreOptions): AccountPairingStore {
  const clock = options.clock ?? Date.now
  mkdirSync(options.dir, { recursive: true, mode: 0o700 })
  const file = join(options.dir, PAIRING_FILE)
  let pairings = load(file)
  let revision = 0
  let changes: Promise<unknown> = Promise.resolve()
  const pending = new Map<string, PendingCode>()

  const prune = (): void => {
    const now = clock()
    for (const [code, held] of pending) if (held.expires <= now) pending.delete(code)
  }
  /** One change at a time, each from the pairings the previous one left; no `save`: nothing changes. */
  const change = <T>(
    next: (current: Pairings) => { readonly save?: Pairings; readonly result: T },
  ): Promise<T> => {
    const run = changes.then(async () => {
      const outcome = next(pairings)
      if (outcome.save === undefined) return outcome.result
      await replaceFileAtomic(file, fileBody(outcome.save), { mode: 0o600 })
      pairings = outcome.save
      revision += 1
      return outcome.result
    })
    changes = run.catch(() => undefined)
    return run
  }
  const withKey = (current: Pairings, account: string, key: string): Pairings => {
    const accounts = new Map(current.accounts)
    accounts.set(account, new Set([...(current.accounts.get(account) ?? []), key]))
    return { ...current, accounts }
  }
  const isPaired = (
    platform: string,
    senderId: string,
    account: string = DEFAULT_ACCOUNT,
  ): boolean => {
    const key = senderKey(platform, senderId)
    return pairings.every.has(key) || pairings.accounts.get(account)?.has(key) === true
  }
  const issue = (platform: string, senderId: string, account: string = DEFAULT_ACCOUNT): string => {
    checkAccount(account)
    prune()
    const key = senderKey(platform, senderId)
    for (const [code, held] of pending) {
      if (held.account === account && senderKey(held.platform, held.senderId) === key) return code
    }
    let code: string
    do code = String(randomInt(100_000, 1_000_000))
    while (pending.has(code))
    pending.set(code, { platform, senderId, account, expires: clock() + CODE_TTL_MS })
    return code
  }
  const approve: AccountPairingStore['approve'] = async (code) => {
    try {
      const approved = await change<Awaited<ReturnType<PairingStore['approve']>>>((current) => {
        prune()
        const held = pending.get(code)
        if (held === undefined) return { result: { ok: false, reason: 'unknown_or_expired' } }
        return {
          save: withKey(current, held.account, senderKey(held.platform, held.senderId)),
          result: { ok: true, platform: held.platform, senderId: held.senderId },
        }
      })
      if (approved.ok) pending.delete(code)
      return approved
    } catch {
      // The code stays pending, so the owner can approve it again once the file can be written.
      return { ok: false, reason: 'write_failed' }
    }
  }

  return {
    issue,
    approve,
    isPaired,
    forAccount: (account) => {
      checkAccount(account)
      return {
        issue: (platform, senderId) => issue(platform, senderId, account),
        approve,
        isPaired: (platform, senderId) => isPaired(platform, senderId, account),
      }
    },
    pair: async (platform, senderId, account) => {
      checkAccount(account)
      const key = senderKey(platform, senderId)
      return change((current) =>
        current.accounts.get(account)?.has(key) === true
          ? { result: false }
          : { save: withKey(current, account, key), result: true },
      )
    },
    unpair: async (platform, senderId, account) => {
      checkAccount(account)
      const key = senderKey(platform, senderId)
      return change((current) => {
        const removed = current.accounts.get(account)?.has(key) === true
        const removedEvery = account === DEFAULT_ACCOUNT && current.every.has(key)
        if (!removed && !removedEvery) return { result: { removed: false, removedEvery: false } }
        const accounts = new Map(current.accounts)
        if (removed)
          accounts.set(
            account,
            new Set([...(current.accounts.get(account) ?? [])].filter((held) => held !== key)),
          )
        const every = removedEvery
          ? new Set([...current.every].filter((held) => held !== key))
          : current.every
        return {
          save: { every, accounts },
          result: { removed: removed || removedEvery, removedEvery },
        }
      })
    },
    paired: (platform, account) => {
      const ofPlatform = (key: string): boolean => key.startsWith(`${platform}:`)
      const every = sorted([...pairings.every].filter(ofPlatform))
      const own = sorted(
        [...(pairings.accounts.get(account) ?? [])].filter(
          (key) => ofPlatform(key) && !every.includes(key),
        ),
      )
      return { every, own }
    },
    get revision() {
      return revision
    },
  }
}
