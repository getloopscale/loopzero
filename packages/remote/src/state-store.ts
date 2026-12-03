import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { type AuthorityState, createAuthorityState } from './authority.js'
import { type ServerBinding, signServerBinding, verifyServerBinding } from './binding.js'
import { fromHex, toHex } from './encoding.js'
import { RemoteRecoveryKitError, RemoteStateError } from './errors.js'
import { ed25519FromSeed, fingerprint, generateSeed } from './keys.js'
import { createRecoveryKit, rootKeyFromKit } from './recovery-kit.js'

const FILE_MODE = 0o600
const DIR_MODE = 0o700
const INSTANCE_FILE = 'instance.json'
const SERVER_KEY_FILE = 'server-key'
const AUTHORITY_FILE = 'authority.json'
/** A tunnel key a move wrote but has not switched to yet. */
const NEXT_SERVER_KEY_FILE = 'server-key.next'
/** Tunnel keys the instance moved away from, kept for a while to tell devices where it went. */
const PREVIOUS_KEYS_FILE = 'previous-keys.json'
/** How long a key the instance moved away from keeps answering devices with the move. */
export const DEFAULT_PREVIOUS_KEY_GRACE_MS = 30 * 24 * 60 * 60_000
/** The most keys kept after moves; older ones stop answering first. */
const MAX_PREVIOUS_KEYS = 8

/** A tunnel key the instance moved away from, and until when it still answers devices. */
export interface PreviousKey {
  readonly seed: Uint8Array
  /** Unix milliseconds. */
  readonly until: number
}

/** What identifies an instance on the tunnel: its id, the root clients pin, and the binding the root signed. */
export interface InstanceRecord {
  readonly version: 1
  readonly instance_id: string
  readonly root_fp: string
  readonly binding: ServerBinding
}

export interface RemoteState {
  readonly instance: InstanceRecord
  /** The 32-byte seed of the tunnel endpoint key. */
  readonly serverSeed: Uint8Array
  readonly authority: AuthorityState
}

/** Write `text` to `path` through a temporary file and a rename, mode 0600. */
export function writePrivateFile(path: string, text: string): void {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temp, text, { mode: FILE_MODE })
    chmodSync(temp, FILE_MODE)
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw new RemoteStateError(`cannot write ${path}`, path, { cause: error })
  }
}

function readSeed(path: string): Uint8Array | undefined {
  if (!existsSync(path)) return undefined
  try {
    return fromHex(readFileSync(path, 'utf8').trim(), 32, 'server-key')
  } catch (error) {
    throw new RemoteStateError(`the tunnel key ${path} is malformed`, path, { cause: error })
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new RemoteStateError(
      `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      path,
      { cause: error },
    )
  }
}

/** True when `dir` already holds an instance's remote-access state. */
export function hasRemoteState(dir: string): boolean {
  return existsSync(join(dir, INSTANCE_FILE))
}

/**
 * Make a new instance identity in `dir`: an instance id, a tunnel key, a recovery kit whose root
 * signs the first binding, and an empty authority. The kit is returned once and never written: show
 * it to the owner and drop it. Refuses a directory that already holds state.
 */
export function initRemoteState(
  dir: string,
  now: number,
): { readonly kit: string; readonly instance: InstanceRecord } {
  if (hasRemoteState(dir))
    throw new RemoteStateError(`${dir} already holds remote-access state`, join(dir, INSTANCE_FILE))
  mkdirSync(dir, { recursive: true, mode: DIR_MODE })
  const kit = createRecoveryKit()
  const root = rootKeyFromKit(kit.text)
  const serverSeed = generateSeed()
  const instance_id = randomBytes(16).toString('hex')
  const binding = signServerBinding(
    {
      instance_id,
      server_key: toHex(ed25519FromSeed(serverSeed).publicKey),
      binding_seq: 1,
      issued_at: Math.floor(now / 1000),
    },
    root,
  )
  const instance: InstanceRecord = {
    version: 1,
    instance_id,
    root_fp: fingerprint(root.publicKey),
    binding,
  }
  writePrivateFile(join(dir, SERVER_KEY_FILE), toHex(serverSeed))
  writePrivateFile(join(dir, AUTHORITY_FILE), JSON.stringify(createAuthorityState(instance_id)))
  writePrivateFile(join(dir, INSTANCE_FILE), JSON.stringify(instance))
  return { kit: kit.text, instance }
}

/**
 * The state in `dir`, checked: the binding verifies under the recorded root and names the key in
 * `server-key`. A missing or mismatched file is a `RemoteStateError` naming it; nothing is repaired.
 */
export function loadRemoteState(dir: string): RemoteState {
  const instancePath = join(dir, INSTANCE_FILE)
  if (!hasRemoteState(dir))
    throw new RemoteStateError(
      `no remote-access state in ${dir}: initialize it first`,
      instancePath,
    )
  const instance = readJson(instancePath) as InstanceRecord
  const keyPath = join(dir, SERVER_KEY_FILE)
  const pin = { root_fp: instance.root_fp, instance_id: instance.instance_id }
  const named = (seed: Uint8Array): boolean => {
    try {
      verifyServerBinding(instance.binding, pin, {
        serverKey: toHex(ed25519FromSeed(seed).publicKey),
      })
      return true
    } catch {
      return false
    }
  }
  let serverSeed = readSeed(keyPath)
  if (serverSeed === undefined || !named(serverSeed)) {
    // A move that stored its binding but stopped before switching keys finishes here.
    const nextPath = join(dir, NEXT_SERVER_KEY_FILE)
    const next = readSeed(nextPath)
    if (next === undefined || !named(next))
      throw new RemoteStateError(
        `the tunnel key in ${keyPath} is missing or is not the one the signed binding names`,
        keyPath,
      )
    renameSync(nextPath, keyPath)
    serverSeed = next
  }
  const stored = readJson(join(dir, AUTHORITY_FILE)) as Partial<
    Record<'version' | 'instance_id', unknown>
  > | null
  if (stored?.version !== 1 || stored.instance_id !== instance.instance_id)
    throw new RemoteStateError(
      `${join(dir, AUTHORITY_FILE)} belongs to another instance`,
      join(dir, AUTHORITY_FILE),
    )
  return { instance, serverSeed, authority: stored as unknown as AuthorityState }
}

export function saveAuthority(dir: string, authority: AuthorityState): void {
  writePrivateFile(join(dir, AUTHORITY_FILE), JSON.stringify(authority))
}

/**
 * Move the instance to a new tunnel key with its recovery kit: the kit must derive the recorded
 * root, and the new binding is numbered above the current one. Members, nodes and invites stay.
 */
export function rebindRemoteState(
  dir: string,
  kitText: string,
  now: number,
  options: { readonly previousKeyGraceMs?: number } = {},
): {
  readonly instance: InstanceRecord
  readonly serverSeed: Uint8Array
  readonly previousSeed: Uint8Array
} {
  const grace = options.previousKeyGraceMs ?? DEFAULT_PREVIOUS_KEY_GRACE_MS
  if (!Number.isSafeInteger(grace) || grace < 0)
    throw new RemoteStateError(
      `previousKeyGraceMs must be a non-negative integer of milliseconds, got ${String(grace)}`,
      join(dir, PREVIOUS_KEYS_FILE),
    )
  const current = loadRemoteState(dir)
  const root = rootKeyFromKit(kitText)
  if (fingerprint(root.publicKey) !== current.instance.root_fp)
    throw new RemoteRecoveryKitError(
      'this recovery kit belongs to another instance',
      'other_instance',
    )
  const serverSeed = generateSeed()
  const binding = signServerBinding(
    {
      instance_id: current.instance.instance_id,
      server_key: toHex(ed25519FromSeed(serverSeed).publicKey),
      binding_seq: current.instance.binding.body.binding_seq + 1,
      issued_at: Math.floor(now / 1000),
    },
    root,
  )
  const instance: InstanceRecord = { ...current.instance, binding }
  // The key moved away from is recorded first: a crash after this still lets it tell devices.
  if (grace > 0)
    savePreviousKeys(dir, [
      { seed: current.serverSeed, until: now + grace },
      ...loadPreviousKeys(dir, now),
    ])
  // Staged key, then the binding, then the switch: a crash at any point leaves a state
  // `loadRemoteState` either serves as before or finishes moving.
  writePrivateFile(join(dir, NEXT_SERVER_KEY_FILE), toHex(serverSeed))
  writePrivateFile(join(dir, INSTANCE_FILE), JSON.stringify(instance))
  renameSync(join(dir, NEXT_SERVER_KEY_FILE), join(dir, SERVER_KEY_FILE))
  return { instance, serverSeed, previousSeed: current.serverSeed }
}

function savePreviousKeys(dir: string, keys: readonly PreviousKey[]): void {
  writePrivateFile(
    join(dir, PREVIOUS_KEYS_FILE),
    JSON.stringify(
      keys.slice(0, MAX_PREVIOUS_KEYS).map(({ seed, until }) => ({ seed: toHex(seed), until })),
    ),
  )
}

/**
 * The keys the instance moved away from that still answer at `now`, newest first. A malformed file
 * is a `RemoteStateError`: a key that silently stopped answering would strand the devices on it.
 */
export function loadPreviousKeys(dir: string, now: number): PreviousKey[] {
  const path = join(dir, PREVIOUS_KEYS_FILE)
  if (!existsSync(path)) return []
  const stored = readJson(path)
  if (!Array.isArray(stored))
    throw new RemoteStateError(`${path} is not a list of previous keys`, path)
  return stored
    .map((entry: unknown): PreviousKey => {
      const { seed, until } = (entry ?? {}) as { seed?: unknown; until?: unknown }
      if (typeof seed !== 'string' || !Number.isSafeInteger(until))
        throw new RemoteStateError(`${path} holds a malformed previous key`, path)
      try {
        return { seed: fromHex(seed, 32, 'previous key'), until: until as number }
      } catch (error) {
        throw new RemoteStateError(`${path} holds a malformed previous key`, path, { cause: error })
      }
    })
    .filter((key) => key.until > now)
}

/** Delete the instance identity: the tunnel key, the binding and the authority. Linking again makes a new instance. */
export function deleteRemoteState(dir: string): void {
  for (const file of [
    INSTANCE_FILE,
    SERVER_KEY_FILE,
    NEXT_SERVER_KEY_FILE,
    AUTHORITY_FILE,
    PREVIOUS_KEYS_FILE,
  ]) {
    try {
      rmSync(join(dir, file), { force: true })
    } catch (error) {
      throw new RemoteStateError(`cannot delete ${join(dir, file)}`, join(dir, file), {
        cause: error,
      })
    }
  }
}
