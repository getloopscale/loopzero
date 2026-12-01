/* eslint-disable security/detect-non-literal-fs-filename --
 * The one file this store reads and writes is the path its owner passed to `openBrowserSessionStore`,
 * never a value from a request.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { BrowserAccessError } from './errors.js'
import { digestOf, matchesDigest, randomSecret } from './secrets.js'

/** How a browser got its session: approved by pairing code, or signed in as a Telegram Mini App. */
export type BrowserSessionKind = 'paired' | 'telegram'

/** One browser session as it is listed. It never holds the credential. */
export interface BrowserSession {
  /** Public and stable: what an owner names to revoke it. 12 hex characters. */
  readonly id: string
  readonly kind: BrowserSessionKind
  /** What the owner sees in a list: the browser's description, or the Telegram user. */
  readonly label: string
  /** Who the session acts for, when the issuer knows (a Telegram user id). */
  readonly subject?: string
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds; the session is refused from then on. */
  readonly expiresAt: number
}

/** A session just issued, with the credential the browser holds. The store keeps only its digest. */
export interface IssuedBrowserSession {
  readonly session: BrowserSession
  readonly credential: string
}

export interface IssueBrowserSessionInput {
  readonly kind: BrowserSessionKind
  readonly label: string
  readonly ttlMs: number
  readonly subject?: string
}

export interface BrowserSessionStore {
  /** Issue a session and save it before the credential is returned. */
  issue(input: IssueBrowserSessionInput): Promise<IssuedBrowserSession>
  /** The live session `credential` names, compared in constant time; `undefined` for any other value. */
  verify(credential: string): BrowserSession | undefined
  /** The sessions that have not expired, oldest first. */
  list(): readonly BrowserSession[]
  /** Revoke the session `id` names and save; `false` when no live session has that id. */
  revoke(id: string): Promise<boolean>
}

export interface BrowserSessionStoreOptions {
  /** The JSON file the sessions live in. Created with mode 0600 in a 0700 directory. */
  readonly file: string
  readonly now?: () => number
}

interface StoredSession extends BrowserSession {
  /** base64url SHA-256 of the credential's secret part. */
  readonly secretDigest: string
}

interface SessionFile {
  readonly version: 1
  readonly sessions: readonly StoredSession[]
}

const CREDENTIAL_PREFIX = 'lzb1'
const SESSION_ID = /^[0-9a-f]{12}$/
/** A SHA-256 digest in base64url: 32 bytes, 43 characters. */
const DIGEST = /^[A-Za-z0-9_-]{43}$/
const MAX_LABEL_LENGTH = 120

/** `lzb1.<id>.<secret>`: the id finds the entry, the secret is what is compared. */
const credentialOf = (id: string, secret: string): string => `${CREDENTIAL_PREFIX}.${id}.${secret}`

function parseCredential(credential: string): { id: string; secret: string } | undefined {
  const parts = credential.split('.')
  if (parts.length !== 3) return undefined
  const [prefix, id, secret] = parts as [string, string, string]
  if (prefix !== CREDENTIAL_PREFIX) return undefined
  if (!SESSION_ID.test(id) || secret.length < 32) return undefined
  return { id, secret }
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.id === 'string' &&
    SESSION_ID.test(entry.id) &&
    (entry.kind === 'paired' || entry.kind === 'telegram') &&
    typeof entry.label === 'string' &&
    (entry.subject === undefined || typeof entry.subject === 'string') &&
    typeof entry.createdAt === 'number' &&
    typeof entry.expiresAt === 'number' &&
    typeof entry.secretDigest === 'string' &&
    DIGEST.test(entry.secretDigest)
  )
}

function load(file: string): StoredSession[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new BrowserAccessError(
      'store_unreadable',
      `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new BrowserAccessError(
      'store_malformed',
      `${file} is not JSON; move it aside to start with no browser session`,
      { cause: error },
    )
  }
  const sessions = (parsed as Partial<SessionFile> | null)?.sessions
  if (
    (parsed as Partial<SessionFile> | null)?.version !== 1 ||
    !Array.isArray(sessions) ||
    !sessions.every(isStoredSession)
  ) {
    throw new BrowserAccessError(
      'store_malformed',
      `${file} is not a browser session file (expected {"version":1,"sessions":[...]})`,
    )
  }
  return sessions
}

const publicView = ({ secretDigest: _secret, ...session }: StoredSession): BrowserSession => session

/** Printable, single line and bounded: a label comes from a request header. */
export function cleanLabel(label: string): string {
  const flat = label
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (flat === '' ? 'unnamed browser' : flat).slice(0, MAX_LABEL_LENGTH)
}

/**
 * Browser sessions kept in one JSON file: what a paired browser or a Telegram Mini App holds instead
 * of the app's master token. The file holds a SHA-256 digest of each credential's secret, never the
 * credential. Writes are atomic (temp file and rename) with mode 0600, one at a time in the order
 * asked; expired sessions are dropped on every write. A file that is not a session file is refused
 * with `BrowserAccessError` and left as it is.
 */
export function openBrowserSessionStore(options: BrowserSessionStoreOptions): BrowserSessionStore {
  const now = options.now ?? Date.now
  const { file } = options
  const dir = dirname(file)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dir, 0o700)
  }
  let sessions = load(file)
  let changes: Promise<unknown> = Promise.resolve()
  const live = (): StoredSession[] => sessions.filter((entry) => entry.expiresAt > now())

  /** One change at a time, each from the list the previous one saved. A failed save changes nothing. */
  const change = <R>(
    next: (current: StoredSession[]) => { sessions: StoredSession[]; result: R },
  ) => {
    const run = changes.then(async () => {
      const { sessions: updated, result } = next(live())
      const body: SessionFile = { version: 1, sessions: updated }
      await replaceFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
      sessions = updated
      return result
    })
    changes = run.catch(() => undefined)
    return run
  }

  return {
    issue(input) {
      if (!Number.isSafeInteger(input.ttlMs) || input.ttlMs <= 0) {
        return Promise.reject(
          new BrowserAccessError('invalid_option', 'ttlMs must be a positive integer'),
        )
      }
      const id = randomBytes(6).toString('hex')
      const secret = randomSecret()
      const createdAt = now()
      const stored: StoredSession = {
        id,
        kind: input.kind,
        label: cleanLabel(input.label),
        ...(input.subject === undefined ? {} : { subject: input.subject }),
        createdAt,
        expiresAt: createdAt + input.ttlMs,
        secretDigest: digestOf(secret).toString('base64url'),
      }
      return change((current) => ({
        sessions: [...current, stored],
        result: { session: publicView(stored), credential: credentialOf(id, secret) },
      }))
    },
    verify(credential) {
      const parsed = parseCredential(credential)
      if (parsed === undefined) return undefined
      const entry = sessions.find((held) => held.id === parsed.id)
      if (entry === undefined || entry.expiresAt <= now()) return undefined
      return matchesDigest(parsed.secret, Buffer.from(entry.secretDigest, 'base64url'))
        ? publicView(entry)
        : undefined
    },
    list: () => live().map(publicView),
    revoke(id) {
      if (!live().some((entry) => entry.id === id)) return Promise.resolve(false)
      return change((current) => {
        const kept = current.filter((entry) => entry.id !== id)
        return { sessions: kept, result: kept.length < current.length }
      })
    },
  }
}
