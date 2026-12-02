/** Sub-path entry: loopzero-remote/join — the device side: enroll with an invite, then reach the instance through a local forward. */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'

import { type ServerBinding, verifyServerBinding } from '../binding.js'
import { fromHex, toHex } from '../encoding.js'
import { RemoteEnrollmentError, RemoteStateError } from '../errors.js'
import { createMessageReader, writeMessage } from '../framing.js'
import { deriveProofKey, type InviteKind, inviteProof, parseInviteLink } from '../invite.js'
import { displayFingerprint, ed25519FromSeed, generateSeed } from '../keys.js'
import { parseRetargetNotice } from '../retarget.js'
import { writePrivateFile } from '../state-store.js'
import { RemoteStreamDuplex } from '../stream-duplex.js'
import {
  CLOSE_CODES,
  type ConnectionEnd,
  ENROLL_PROTOCOL,
  type RemoteConnection,
  type RemoteTransport,
  type RemoteTransportFactory,
  TUNNEL_PROTOCOL,
} from '../transport.js'
import { type DeviceDescription, verificationCode } from '../verification-code.js'

const DEVICE_KEY_FILE = 'device-key'
const TARGET_FILE = 'target.json'

/** What a device keeps after it joined: where to dial, what to pin, and what the instance granted it. */
export interface RemoteTarget {
  readonly version: 1
  readonly instance_id: string
  readonly root_fp: string
  readonly binding: ServerBinding
  readonly relay_url: string | undefined
  readonly addresses: readonly string[]
  readonly member_id: string
  readonly kind: InviteKind
  readonly role: string
  /** The app credential the instance handed over at approval, when it made one. */
  readonly credential?: string
}

/** This device's tunnel key in `dir`, made on first use (mode 0600). */
export function deviceSeed(dir: string): Uint8Array {
  const path = join(dir, DEVICE_KEY_FILE)
  if (existsSync(path)) {
    try {
      return fromHex(readFileSync(path, 'utf8').trim(), 32, 'device-key')
    } catch (error) {
      throw new RemoteStateError(`the device key ${path} is malformed`, path, { cause: error })
    }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const seed = generateSeed()
  writePrivateFile(path, toHex(seed))
  return seed
}

/** The target this device joined, or `undefined` before it joined. */
export function readRemoteTarget(dir: string): RemoteTarget | undefined {
  const path = join(dir, TARGET_FILE)
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RemoteTarget
  } catch (error) {
    throw new RemoteStateError(`cannot read ${path}`, path, { cause: error })
  }
}

/** What a joining device shows while the owner decides. */
export interface PendingJoin {
  /** The six digits to read to the owner, who types them to approve. */
  readonly code: string
  readonly request_id: string
  /** The instance's root, as four groups of five, to compare with what the owner sees. */
  readonly root_fingerprint: string
}

export interface JoinOptions {
  /** The `loopzero-remote://join#…` link; it holds a single-use secret. */
  readonly link: string
  /** Where the device key and the target live. */
  readonly dir: string
  readonly transport: RemoteTransportFactory
  /** The name the owner sees. */
  readonly label: string
  readonly description?: DeviceDescription
  readonly onPending: (pending: PendingJoin) => void
  /** Replace a target this directory already holds. Default false: joining twice is refused. */
  readonly replace?: boolean
}

function answerOf(
  message: Record<string, unknown> | undefined,
  what: string,
): Record<string, unknown> {
  if (message === undefined)
    throw new RemoteEnrollmentError(`the instance hung up before ${what}`, 'hung_up')
  if (message.type === 'refused')
    throw new RemoteEnrollmentError(
      `the instance refused the invite: ${String(message.reason)}`,
      String(message.reason),
    )
  if (message.type === 'denied')
    throw new RemoteEnrollmentError('the owner denied this device', 'denied')
  if (message.type === 'burned')
    throw new RemoteEnrollmentError(
      'another device redeemed this invite too, so it was burned: ask the owner for a new one',
      'burned',
    )
  return message
}

/**
 * Enroll this device with an invite link: dial the instance's key through the link's relay, prove
 * the invite's secret, show the six digits, and wait for the owner. Once approved, the binding is
 * verified against the root the link names before anything is saved.
 */
export async function joinRemote(options: JoinOptions): Promise<RemoteTarget> {
  const link = parseInviteLink(options.link)
  if (!options.replace && readRemoteTarget(options.dir) !== undefined)
    throw new RemoteEnrollmentError(
      `${options.dir} already joined an instance; pass replace to join again`,
      'already_joined',
    )
  const seed = deviceSeed(options.dir)
  const peerKey = toHex(ed25519FromSeed(seed).publicKey)
  const transport = await options.transport(seed)
  let conn: RemoteConnection | undefined
  try {
    conn = await transport.connect(
      { endpointId: link.server_key, relayUrl: link.relay_url, addresses: link.addresses },
      ENROLL_PROTOCOL,
    )
    if (conn.peerKey !== link.server_key)
      throw new RemoteEnrollmentError(
        'the instance answered with another key than the link names',
        'wrong_server',
      )
    const stream = await conn.openStream()
    const reader = createMessageReader(stream)
    await writeMessage(stream, {
      type: 'redeem',
      invite_id: link.invite_id,
      proof: inviteProof(deriveProofKey(link.secret), {
        instance_id: link.instance_id,
        invite_id: link.invite_id,
        peer_key: peerKey,
      }),
      label: options.label,
      ...(options.description === undefined ? {} : { description: options.description }),
    })
    const first = answerOf(await reader.next(), 'answering the redemption')
    let decision = first
    if (first.type === 'pending') {
      if (typeof first.nonce !== 'string' || typeof first.request_id !== 'string')
        throw new RemoteEnrollmentError('the instance sent a malformed pending answer', 'protocol')
      options.onPending({
        code: verificationCode({
          instance_id: link.instance_id,
          invite_id: link.invite_id,
          peer_key: peerKey,
          label: options.label,
          description: options.description,
          nonce: first.nonce,
        }),
        request_id: first.request_id,
        root_fingerprint: displayFingerprint(link.root_fp),
      })
      decision = answerOf(await reader.next(), 'the owner decided')
    }
    if (
      decision.type !== 'approved' ||
      typeof decision.member_id !== 'string' ||
      typeof decision.role !== 'string'
    )
      throw new RemoteEnrollmentError(
        `the instance sent an unexpected answer: ${String(decision.type)}`,
        'protocol',
      )
    const body = verifyServerBinding(
      decision.binding,
      { root_fp: link.root_fp, instance_id: link.instance_id },
      { serverKey: link.server_key },
    )
    const target: RemoteTarget = {
      version: 1,
      instance_id: link.instance_id,
      root_fp: link.root_fp,
      binding: decision.binding as ServerBinding,
      relay_url: link.relay_url,
      addresses: link.addresses,
      member_id: decision.member_id,
      kind: link.kind,
      role: decision.role,
      ...(typeof decision.credential === 'string' ? { credential: decision.credential } : {}),
    }
    if (body.binding_seq < 1)
      throw new RemoteEnrollmentError('the binding sequence is invalid', 'protocol')
    writePrivateFile(join(options.dir, TARGET_FILE), JSON.stringify(target))
    return target
  } finally {
    conn?.close(CLOSE_CODES.shutdown, 'done')
    await transport.close()
  }
}

/**
 * Follow the instance to new keys: accept the notice only if its binding verifies under the pinned
 * root, for the same instance, with a higher sequence than the one held.
 */
export function retargetRemote(dir: string, noticeText: string): RemoteTarget {
  const target = readRemoteTarget(dir)
  if (target === undefined)
    throw new RemoteStateError(`${dir} has not joined an instance`, join(dir, TARGET_FILE))
  const notice = parseRetargetNotice(noticeText)
  const body = verifyServerBinding(
    notice.binding,
    { root_fp: target.root_fp, instance_id: target.instance_id },
    {
      minSeq: target.binding.body.binding_seq + 1,
    },
  )
  const next: RemoteTarget = {
    ...target,
    binding: notice.binding as ServerBinding,
    relay_url: notice.relay_url,
    addresses: notice.addresses,
  }
  if (body.server_key !== next.binding.body.server_key)
    throw new RemoteStateError('the notice binding is inconsistent', join(dir, TARGET_FILE))
  writePrivateFile(join(dir, TARGET_FILE), JSON.stringify(next))
  return next
}

/** A local TCP port that carries every connection through the tunnel to the instance. */
export interface RemoteForward {
  readonly host: string
  readonly port: number
  /** `http://host:port`, for clients that speak HTTP or WebSocket to the instance. */
  readonly url: string
  /** Whether the tunnel currently runs through the relay or directly. */
  path(): 'relay' | 'direct' | 'unknown' | 'disconnected'
  /** Settles when the instance refused or removed this device; the forward stops accepting then. */
  readonly refused: Promise<ConnectionEnd>
  close(): Promise<void>
}

export interface ForwardOptions {
  readonly dir: string
  readonly transport: RemoteTransportFactory
  /** Default `127.0.0.1`. */
  readonly host?: string
  /** Default 0: a free port. */
  readonly port?: number
  readonly log?: (line: string) => void
}

function isRefusal(end: ConnectionEnd): boolean {
  return end.code === CLOSE_CODES.not_a_member || end.code === CLOSE_CODES.revoked
}

/**
 * Open the forward: each local connection becomes one tunnel stream to the instance, which serves
 * it like any client. The tunnel connection is made on first use and again after it drops, unless
 * the instance refused or removed this device.
 */
export async function openRemoteForward(options: ForwardOptions): Promise<RemoteForward> {
  const target = readRemoteTarget(options.dir)
  if (target === undefined)
    throw new RemoteStateError(
      `${options.dir} has not joined an instance`,
      join(options.dir, TARGET_FILE),
    )
  const log = options.log ?? ((): void => undefined)
  const transport: RemoteTransport = await options.transport(deviceSeed(options.dir))
  let current: Promise<RemoteConnection> | undefined
  let live: RemoteConnection | undefined
  let resolveRefused: ((end: ConnectionEnd) => void) | undefined
  const refused = new Promise<ConnectionEnd>((resolve) => {
    resolveRefused = resolve
  })
  let stopped = false

  function connection(): Promise<RemoteConnection> {
    current ??= transport
      .connect(
        {
          endpointId: target!.binding.body.server_key,
          relayUrl: target!.relay_url,
          addresses: target!.addresses,
        },
        TUNNEL_PROTOCOL,
      )
      .then((conn) => {
        live = conn
        void conn.closed.then((end) => {
          live = undefined
          current = undefined
          if (isRefusal(end)) {
            stopped = true
            resolveRefused?.(end)
          }
        })
        return conn
      })
    current.catch(() => (current = undefined))
    return current
  }

  const sockets = new Set<Socket>()
  const server: Server = createServer((socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    if (stopped) {
      socket.destroy()
      return
    }
    connection()
      .then((conn) => conn.openStream())
      .then((stream) => {
        const tunnel = new RemoteStreamDuplex(stream, 'remote-forward')
        socket.pipe(tunnel).pipe(socket)
        const end = (error?: Error): void => {
          if (error !== undefined) log(`remote forward: ${error.message}`)
          socket.destroy()
          tunnel.destroy()
        }
        socket.on('error', end)
        tunnel.on('error', end)
        socket.on('close', () => tunnel.destroy())
      })
      .catch((error: unknown) => {
        log(
          `remote forward: cannot reach the instance: ${error instanceof Error ? error.message : String(error)}`,
        )
        socket.destroy()
      })
  })
  const host = options.host ?? '127.0.0.1'
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, host, () => {
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new RemoteStateError('the forward did not bind a TCP port', options.dir)
  return {
    host,
    port: address.port,
    url: `http://${host}:${address.port}`,
    path: () => (live === undefined ? 'disconnected' : live.path()),
    refused,
    async close() {
      stopped = true
      const closing = new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
      for (const socket of sockets) socket.destroy()
      await closing
      live?.close(CLOSE_CODES.shutdown, 'shutdown')
      await transport.close()
    },
  }
}

export type { DeviceDescription }
