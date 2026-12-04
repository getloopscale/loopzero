/* eslint-disable security/detect-non-literal-fs-filename --
 * The one file read and written here is the path the owner passed to `openVapidIdentity`, never a
 * value from a request.
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'

import {
  assertVapidSubject,
  createVapidAuthorization,
  generateVapidKeys,
  type VapidKeys,
  vapidSigningKey,
} from './crypto.js'
import { WebPushError } from './errors.js'

/**
 * The application server's VAPID identity. The private key stays inside: nothing returned here
 * holds it, so no caller can hand it to a page or a log line by mistake.
 */
export interface VapidIdentity {
  /** The uncompressed P-256 point, base64url: the `applicationServerKey` a browser subscribes with. */
  readonly publicKey: string
  /** The `Authorization` header for a push service at `audience` (an origin), valid 12 hours from `nowMs`. */
  authorization(audience: string, nowMs: number): string
}

export interface VapidIdentityOptions {
  /** The key file: created 0600 on first open, in a 0700 directory made when missing. */
  readonly file: string
  /** A `mailto:` or `https:` contact for the push services (RFC 8292). */
  readonly subject: string
}

interface KeyFile {
  readonly version: 1
  readonly publicKey: string
  readonly privateKey: string
}

const VALID_FOR_SECONDS = 12 * 3600
const posix = process.platform !== 'win32'

function readKeyFile(file: string): VapidKeys {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    // The cause names the parser's complaint, never the file's bytes.
    throw new WebPushError(
      'key_file',
      `${file} is not a VAPID key file; remove it to make a new key pair`,
      {
        cause: error instanceof SyntaxError ? new SyntaxError('invalid JSON') : error,
      },
    )
  }
  const body = (typeof parsed === 'object' ? parsed : null) as Partial<KeyFile> | null
  if (
    body?.version !== 1 ||
    typeof body.publicKey !== 'string' ||
    typeof body.privateKey !== 'string'
  )
    throw new WebPushError(
      'key_file',
      `${file} is not a VAPID key file; remove it to make a new key pair`,
    )
  const keys = { publicKey: body.publicKey, privateKey: body.privateKey }
  try {
    vapidSigningKey(keys)
  } catch (error) {
    throw new WebPushError(
      'key_file',
      `${file} holds an unusable VAPID key pair: ${(error as Error).message}`,
      { cause: error },
    )
  }
  return keys
}

/**
 * Write a new pair without ever replacing one: the body goes to a 0600 temporary file, which is
 * then hard-linked to `file`. Two processes racing both link; one wins and the other reads its pair.
 */
function createKeyFile(file: string): void {
  const keys = generateVapidKeys()
  const body: KeyFile = { version: 1, ...keys }
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  try {
    linkSync(temporary, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally {
    unlinkSync(temporary)
  }
}

/**
 * Open the VAPID identity kept in `file`, creating a fresh pair there on first use. A file other
 * users could read is set back to 0600. A file that is not a key pair, or whose halves do not
 * belong together, is refused with `WebPushError` `key_file` and left as it is.
 */
export function openVapidIdentity(options: VapidIdentityOptions): VapidIdentity {
  assertVapidSubject(options.subject)
  const { file, subject } = options
  const dir = dirname(file)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (posix) chmodSync(dir, 0o700)
  }
  try {
    if (!existsSync(file)) createKeyFile(file)
    if (posix && (statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600)
  } catch (error) {
    throw new WebPushError('key_file', `${file} cannot be written: ${(error as Error).message}`, {
      cause: error,
    })
  }
  const keys = readKeyFile(file)
  // One header per push service origin and hour, so a burst of sends signs once.
  const cache = new Map<string, { hour: number; header: string }>()
  const identity = {
    publicKey: keys.publicKey,
    authorization(audience: string, nowMs: number): string {
      const hour = Math.floor(nowMs / 3_600_000)
      const held = cache.get(audience)
      if (held?.hour === hour) return held.header
      const header = createVapidAuthorization({
        keys,
        audience,
        subject,
        expiresAt: Math.floor(nowMs / 1000) + VALID_FOR_SECONDS,
      })
      if (cache.size >= 64) cache.clear()
      cache.set(audience, { hour, header })
      return header
    },
  }
  return Object.freeze(identity)
}
