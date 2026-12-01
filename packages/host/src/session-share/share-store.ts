import { randomBytes } from 'node:crypto'

import { isNonBlankString, isRecord, openJsonRecords } from '../sessions/json-records.js'

import { SessionShareError } from './share-error.js'
import { parseSessionSnapshot, type SessionSnapshot } from './snapshot.js'

/** A shared session: a link made here, or a snapshot received from elsewhere. */
export interface SharedSession {
  /** Unguessable: 32 URL-safe characters from 24 random bytes. The link's only credential. */
  readonly id: string
  /** `local`: published from this process; `received`: posted to the receiving endpoint. */
  readonly origin: 'local' | 'received'
  readonly snapshot: SessionSnapshot
  /** The app's key of the session it was made from (`local` only), so its links can be revoked together. */
  readonly sessionKey?: string
  readonly createdAt: string
  readonly expiresAt: string
}

/** Which shared sessions `list` returns. */
export interface SharedSessionFilter {
  /** Only sessions this person owns or took part in. */
  readonly person?: string
  readonly origin?: SharedSession['origin']
}

export interface SessionShareStoreOptions {
  /** The JSON file the shares are kept in, written 0600. An absent file holds none. */
  readonly file: string
  /** The most shares kept; past it, expired ones go first, then the oldest. Default: 500. */
  readonly maxEntries?: number
  readonly now?: () => number
}

export interface PublishOptions {
  /** How long the link lives, in milliseconds. 1 minute to 365 days. */
  readonly ttlMs: number
  readonly sessionKey?: string
}

export interface SessionShareStore {
  /** Keep `snapshot` under a new unguessable id, for `ttlMs`. */
  publish(snapshot: SessionSnapshot, options: PublishOptions): Promise<SharedSession>
  /** Keep a snapshot posted by another instance, for `ttlMs`. */
  receive(snapshot: SessionSnapshot, options: { readonly ttlMs: number }): Promise<SharedSession>
  /** The share `id` while it lives; `undefined` once it expired or was revoked, or never was. */
  get(id: string): SharedSession | undefined
  /** The live shares, newest first. */
  list(filter?: SharedSessionFilter): SharedSession[]
  /** End the share `id` now; `false` when there was none. */
  revoke(id: string): Promise<boolean>
  /** End every link made from session `sessionKey`; how many were ended. */
  revokeSession(sessionKey: string): Promise<number>
  /** Remove the expired shares from the file; how many were removed. */
  prune(): Promise<number>
}

const ID_PATTERN = /^[A-Za-z0-9_-]{32}$/
const MIN_TTL_MS = 60_000
const MAX_TTL_MS = 365 * 86_400_000
const DEFAULT_MAX_ENTRIES = 500
const RECORD_KIND = 'shares'

function readShare(raw: unknown, fail: (detail: string) => never): SharedSession {
  if (!isRecord(raw)) return fail('is not an object')
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) fail('has no valid id')
  if (raw.origin !== 'local' && raw.origin !== 'received') fail('has no origin (local or received)')
  if (!isNonBlankString(raw.createdAt) || Number.isNaN(Date.parse(raw.createdAt)))
    fail('has no createdAt date')
  if (!isNonBlankString(raw.expiresAt) || Number.isNaN(Date.parse(raw.expiresAt)))
    fail('has no expiresAt date')
  if (raw.sessionKey !== undefined && !isNonBlankString(raw.sessionKey))
    fail('has a blank sessionKey')
  let snapshot: SessionSnapshot
  try {
    snapshot = parseSessionSnapshot(raw.snapshot)
  } catch (error) {
    return fail(`has an invalid snapshot: ${(error as Error).message}`)
  }
  return {
    id: raw.id,
    origin: raw.origin,
    snapshot,
    ...(raw.sessionKey === undefined ? {} : { sessionKey: raw.sessionKey }),
    createdAt: raw.createdAt,
    expiresAt: raw.expiresAt,
  }
}

function checkTtl(ttlMs: number): void {
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_TTL_MS || ttlMs > MAX_TTL_MS) {
    throw new SessionShareError(
      'invalid_ttl',
      `a share lives 1 minute to 365 days; ttlMs ${String(ttlMs)} is outside that`,
    )
  }
}

const involves = (snapshot: SessionSnapshot, person: string): boolean =>
  snapshot.owner === person || snapshot.participants.includes(person)

/**
 * The shared sessions of one process, kept in one JSON file so links outlive a restart. Ids are 24
 * random bytes; an expired share is never returned, and is removed by `prune` or when room is
 * needed. Throws `SessionStateFileError` at open on a file it cannot read as shares.
 */
export function openSessionShareStore(options: SessionShareStoreOptions): SessionShareStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new SessionShareError(
      'invalid_options',
      `maxEntries must be a positive integer, got ${String(maxEntries)}`,
    )
  }
  const now = options.now ?? Date.now
  const records = openJsonRecords(options.file, RECORD_KIND, readShare, (share) => share.id)
  const live = (share: SharedSession): boolean => Date.parse(share.expiresAt) > now()

  async function makeRoom(): Promise<void> {
    const all = records.list()
    if (all.length < maxEntries) return
    for (const share of all.filter((entry) => !live(entry))) await records.delete(share.id)
    const left = records.list().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    for (const share of left.slice(0, Math.max(0, left.length - maxEntries + 1))) {
      await records.delete(share.id)
    }
  }

  async function add(
    origin: SharedSession['origin'],
    snapshot: SessionSnapshot,
    ttlMs: number,
    sessionKey?: string,
  ): Promise<SharedSession> {
    checkTtl(ttlMs)
    await makeRoom()
    const at = now()
    const share: SharedSession = {
      id: randomBytes(24).toString('base64url'),
      origin,
      snapshot,
      ...(sessionKey === undefined ? {} : { sessionKey }),
      createdAt: new Date(at).toISOString(),
      expiresAt: new Date(at + ttlMs).toISOString(),
    }
    await records.set(share.id, share)
    return share
  }

  return {
    publish: (snapshot, publish) => add('local', snapshot, publish.ttlMs, publish.sessionKey),
    receive: (snapshot, receive) => add('received', snapshot, receive.ttlMs),
    get(id) {
      if (!ID_PATTERN.test(id)) return undefined
      const share = records.get(id)
      return share !== undefined && live(share) ? share : undefined
    },
    list(filter = {}) {
      return records
        .list()
        .filter(
          (share) =>
            live(share) &&
            (filter.origin === undefined || share.origin === filter.origin) &&
            (filter.person === undefined || involves(share.snapshot, filter.person)),
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    },
    revoke: (id) => (ID_PATTERN.test(id) ? records.delete(id) : Promise.resolve(false)),
    async revokeSession(sessionKey) {
      const matching = records.list().filter((share) => share.sessionKey === sessionKey)
      for (const share of matching) await records.delete(share.id)
      return matching.length
    },
    async prune() {
      const expired = records.list().filter((share) => !live(share))
      for (const share of expired) await records.delete(share.id)
      return expired.length
    },
  }
}
