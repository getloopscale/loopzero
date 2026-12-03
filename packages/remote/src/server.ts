import { randomBytes } from 'node:crypto'

import {
  type AuthorityEvent,
  type AuthorityRefusal,
  type AuthorityResult,
  type AuthorityState,
  admittedMember,
  approveRequest,
  denyRequest,
  dropSpentInvites,
  type MemberRecord,
  pendingRequests,
  redeemInvite,
  registerInvite,
  removeEveryone,
  revokeMember,
  setMemberAppRef,
} from './authority.js'
import type { ServerBinding } from './binding.js'
import { toHex } from './encoding.js'
import { RemoteAccessError, RemoteStateError } from './errors.js'
import { createMessageReader, writeMessage } from './framing.js'
import { signHandoff } from './handoff.js'
import { buildInviteLink, deriveProofKey, type InviteKind } from './invite.js'
import { displayFingerprint, type Ed25519Key, ed25519FromSeed } from './keys.js'
import { buildRetargetNotice } from './retarget.js'
import {
  DEFAULT_PREVIOUS_KEY_GRACE_MS,
  deleteRemoteState,
  type InstanceRecord,
  loadPreviousKeys,
  loadRemoteState,
  rebindRemoteState,
  saveAuthority,
} from './state-store.js'
import { RemoteStreamDuplex } from './stream-duplex.js'
import {
  CLOSE_CODES,
  ENROLL_PROTOCOL,
  type RemoteConnection,
  type RemoteTransport,
  type RemoteTransportFactory,
  TUNNEL_PROTOCOL,
} from './transport.js'
import type { DeviceDescription } from './verification-code.js'
import { generateNonce } from './verification-code.js'

/** How long a device has to send its redemption after it connects. */
const FIRST_MESSAGE_TIMEOUT_MS = 10_000
/** An approval whose device was not connected waits this long for it to come back. */
const DELIVERY_TTL_MS = 10 * 60_000
/** Enrollment connections at once; more are closed `busy`. */
const MAX_CONCURRENT_ENROLLMENTS = 16
const DEFAULT_ENROLLMENTS_PER_MINUTE = 30
/** How long an answered device has to read the answer and hang up. */
const ANSWER_DRAIN_MS = 5_000
/** How long a device has to acknowledge a pushed move before its connection closes anyway. */
const RETARGET_ACK_MS = 5_000

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}

/** What the app hands an approved device, over the encrypted enrollment stream. */
export interface RemoteGrant {
  /** A credential the device presents to the app through the tunnel (a bearer token). */
  readonly credential?: string
  /** The app's handle for that credential, kept on the member so revoking it can revoke the credential. */
  readonly app_ref?: string
}

/** A refusal of an owner action, with the authority's reason. */
export class RemoteOwnerActionError extends RemoteAccessError {
  constructor(
    message: string,
    readonly reason: AuthorityRefusal | 'closed' | 'grant_failed',
  ) {
    super('REMOTE_OWNER_ACTION', message)
    this.name = 'RemoteOwnerActionError'
  }
}

export interface RemoteServerOptions {
  /** The directory `initRemoteState` wrote. */
  readonly dir: string
  readonly transport: RemoteTransportFactory
  /** One tunnel stream of an admitted member, as a socket: hand it to an HTTP server's `connection` event. */
  readonly onTunnelStream: (socket: RemoteStreamDuplex, member: MemberRecord) => void
  /** Called once per approval before the device hears of it; what it returns travels to the device. */
  readonly grant?: (member: MemberRecord) => Promise<RemoteGrant | undefined>
  /** Every authority event after it is stored: a request waiting, an invite burned, a member added or removed. */
  readonly onEvent?: (event: AuthorityEvent) => void
  readonly log?: (line: string) => void
  readonly now?: () => number
  /** Enrollment attempts accepted per minute, across all keys. Default 30. */
  readonly enrollmentsPerMinute?: number
  /**
   * After `rebind`, how long the key moved away from keeps answering: a member that dials it gets
   * the move pushed, signed by that key, and follows on its own. Default 30 days; 0 stops the old key
   * at once, and devices then need the notice by hand.
   */
  readonly previousKeyGraceMs?: number
}

export interface PendingView {
  readonly request_id: string
  readonly invite_id: string
  readonly kind: InviteKind
  readonly role: string
  readonly label: string
  readonly invite_label: string
  readonly peer_fingerprint: string
  readonly description?: DeviceDescription
  readonly requested_at: number
}

export interface MemberView {
  readonly member_id: string
  readonly kind: InviteKind
  readonly role: string
  readonly label: string
  readonly peer_fingerprint: string
  readonly added_at: number
  readonly connected: boolean
  readonly path?: 'relay' | 'direct' | 'unknown'
}

export interface RemoteStatus {
  readonly instance_id: string
  readonly root_fingerprint: string
  readonly server_key: string
  readonly binding_seq: number
  readonly relay_url: string | undefined
  readonly members: number
  readonly pending: number
}

/** What `rebind` returns: the new binding, the notice for devices, and how many were told at once. */
export interface RebindResult {
  readonly binding: ServerBinding
  /** The `loopzero-remote://retarget#...` notice, for a device that was away longer than the grace. */
  readonly notice: string
  /** Members connected at the move that acknowledged the pushed notice. */
  readonly notified: number
}

export interface CreatedInvite {
  /** The link to hand the device; it holds the single-use secret. */
  readonly link: string
  readonly invite_id: string
  readonly expires_at: number
}

export interface RemoteServer {
  status(): RemoteStatus
  createInvite(input: {
    readonly kind: InviteKind
    readonly role: string
    readonly label: string
    readonly ttlMs: number
  }): CreatedInvite
  pending(): readonly PendingView[]
  /** Admit a pending request whose device shows `code`. */
  approve(request_id: string, code: string): Promise<MemberView>
  deny(request_id: string): void
  members(): readonly MemberView[]
  /** The admitted member with this id, as the ingress labels its streams. */
  member(member_id: string): MemberRecord | undefined
  revoke(member_id: string): void
  /**
   * Move to a new tunnel key with the recovery kit. Connected members get the move pushed at once,
   * and the old key keeps answering others with it for `previousKeyGraceMs`.
   */
  rebind(kit: string): Promise<RebindResult>
  /** Remove everyone, stop the tunnel and delete the identity. */
  unlink(): Promise<{ readonly removed: number }>
  close(): Promise<void>
}

function fingerprintOf(peerKey: string): string {
  return displayFingerprint(peerKey)
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex')
}

/** A token bucket: `perMinute` tokens, refilled continuously. */
function rateLimiter(perMinute: number, now: () => number): () => boolean {
  let tokens = perMinute
  let last = now()
  return () => {
    const at = now()
    tokens = Math.min(perMinute, tokens + ((at - last) * perMinute) / 60_000)
    last = at
    if (tokens < 1) return false
    tokens -= 1
    return true
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new RemoteAccessError('REMOTE_TIMEOUT', `${what} did not arrive within ${ms} ms`))
      }, ms)
    }),
  ]).finally(() => {
    clearTimeout(timer)
  })
}

type Decision = Record<string, unknown>

/**
 * Serve remote access for the instance whose state is in `options.dir`: enrollment for invited
 * devices, and the tunnel for admitted ones. Every tunnel stream reaches `onTunnelStream` as a
 * socket labelled `remote:<member id>`. Owner actions are methods; the app exposes them only to its
 * owner (and `rebind` and `unlink` only to an operator on the machine itself).
 */
export async function startRemoteServer(options: RemoteServerOptions): Promise<RemoteServer> {
  const now = options.now ?? Date.now
  const log = options.log ?? ((): void => undefined)
  const loaded = loadRemoteState(options.dir)
  let instance: InstanceRecord = loaded.instance
  let state: AuthorityState = dropSpentInvites(loaded.authority, now())
  let transport: RemoteTransport = await options.transport(loaded.serverSeed)
  const graceMs = options.previousKeyGraceMs ?? DEFAULT_PREVIOUS_KEY_GRACE_MS
  /** Keys moved away from that still answer, each with the endpoint it answers on. */
  const previous = new Map<RemoteTransport, { readonly key: Ed25519Key; readonly until: number }>()
  let closed = false
  const takeEnrollment = rateLimiter(
    options.enrollmentsPerMinute ?? DEFAULT_ENROLLMENTS_PER_MINUTE,
    now,
  )
  let enrolling = 0
  /** Open tunnel connections: the member's key, and the endpoint the connection reached. */
  const tunnels = new Map<
    RemoteConnection,
    { readonly peerKey: string; readonly via: RemoteTransport }
  >()
  const waiters = new Map<
    string,
    { readonly invite_id: string; readonly resolve: (decision: Decision) => void }
  >()
  const deliveries = new Map<string, { readonly message: Decision; readonly until: number }>()

  function closeTunnelsOf(peerKey: string | undefined, code: number, reason: string): void {
    for (const [conn, tunnel] of tunnels)
      if (peerKey === undefined || tunnel.peerKey === peerKey) conn.close(code, reason)
  }

  function commit<T>(result: AuthorityResult<T>): AuthorityResult<T> {
    if (result.state !== state) {
      saveAuthority(options.dir, result.state)
      state = result.state
    }
    for (const event of result.events) {
      if (event.type === 'member_removed')
        closeTunnelsOf(event.peer_key, CLOSE_CODES.revoked, 'revoked')
      if (event.type === 'invite_burned') {
        for (const [request_id, waiter] of waiters)
          if (waiter.invite_id === event.invite_id) {
            waiters.delete(request_id)
            waiter.resolve({ type: 'burned' })
          }
      }
      options.onEvent?.(event)
    }
    return result
  }

  function ownerRefusal(
    result: { readonly ok: false; readonly reason: AuthorityRefusal },
    what: string,
  ): never {
    throw new RemoteOwnerActionError(`cannot ${what}: ${result.reason}`, result.reason)
  }

  async function enroll(conn: RemoteConnection): Promise<void> {
    if (enrolling >= MAX_CONCURRENT_ENROLLMENTS || !takeEnrollment()) {
      conn.close(CLOSE_CODES.busy, 'busy')
      return
    }
    enrolling += 1
    try {
      const stream = await withTimeout(
        conn.acceptStream(),
        FIRST_MESSAGE_TIMEOUT_MS,
        'the enrollment stream',
      )
      if (stream === undefined) return
      const message = await withTimeout(
        createMessageReader(stream).next(),
        FIRST_MESSAGE_TIMEOUT_MS,
        'the redemption',
      )
      const answer = async (reply: Decision): Promise<void> => {
        await writeMessage(stream, reply)
        await stream.finish()
      }
      if (
        message?.type !== 'redeem' ||
        typeof message.invite_id !== 'string' ||
        typeof message.proof !== 'string' ||
        typeof message.label !== 'string'
      ) {
        await answer({ type: 'refused', reason: 'bad_message' })
        return
      }
      const deliveryKey = `${message.invite_id}:${conn.peerKey}`
      const delivered = deliveries.get(deliveryKey)
      if (delivered !== undefined && delivered.until >= now()) {
        deliveries.delete(deliveryKey)
        await answer(delivered.message)
        return
      }
      const description = message.description as DeviceDescription | undefined
      const result = commit(
        redeemInvite(
          state,
          {
            invite_id: message.invite_id,
            peer_key: conn.peerKey,
            proof: message.proof,
            label: message.label,
            ...(description === undefined ? {} : { description }),
          },
          { nonce: generateNonce(), request_id: randomHex(16), now: now() },
        ),
      )
      if (!result.ok) {
        await answer({ type: 'refused', reason: result.reason })
        return
      }
      const request = result.value
      // The waiter exists before the device hears it is pending: the owner can approve as soon as
      // the device shows its code, which may be before this write's own promise settles.
      const decided = new Promise<Decision | undefined>((resolve) => {
        waiters.set(request.request_id, { invite_id: message.invite_id as string, resolve })
        void conn.closed.then(() => {
          resolve(undefined)
        })
      })
      await writeMessage(stream, {
        type: 'pending',
        request_id: request.request_id,
        nonce: request.nonce,
      })
      const decision = await decided
      waiters.delete(request.request_id)
      if (decision !== undefined) await answer(decision)
    } catch (error) {
      log(
        `remote: enrollment from ${fingerprintOf(conn.peerKey)} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      enrolling -= 1
      // Closing at once would drop an answer still in flight: the device closes after reading it.
      await Promise.race([conn.closed, delay(ANSWER_DRAIN_MS)])
      conn.close(CLOSE_CODES.enrollment_done, 'enrollment done')
    }
  }

  /** The notice of the current binding, as a device needs it to follow a move. */
  function currentNotice(): string {
    const hints = transport.addressHints()
    return buildRetargetNotice({
      binding: instance.binding,
      relay_url: hints.relayUrl,
      addresses: hints.relayUrl === undefined ? hints.addresses : [],
    })
  }

  /**
   * Tell a member on a key the instance moved away from where it went: the notice, and a handoff
   * that key signs. Resolves whether the device acknowledged it; the connection is closed `moved`.
   */
  async function pushMove(conn: RemoteConnection, from: Ed25519Key): Promise<boolean> {
    let acknowledged = false
    try {
      const stream = await conn.openStream()
      await writeMessage(stream, {
        type: 'retarget',
        notice: currentNotice(),
        handoff: signHandoff(
          {
            instance_id: instance.instance_id,
            to_key: instance.binding.body.server_key,
            binding_seq: instance.binding.body.binding_seq,
          },
          from,
        ),
      })
      await stream.finish()
      const reply = await withTimeout(
        createMessageReader(stream).next(),
        RETARGET_ACK_MS,
        'the acknowledgement of the move',
      )
      acknowledged = reply?.type === 'retarget_ok'
      if (!acknowledged)
        log(
          `remote: ${fingerprintOf(conn.peerKey)} refused the move: ${typeof reply?.reason === 'string' ? reply.reason : 'no answer'}`,
        )
    } catch (error) {
      log(
        `remote: the move could not be pushed to ${fingerprintOf(conn.peerKey)}: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      conn.close(CLOSE_CODES.moved, 'moved')
    }
    return acknowledged
  }

  /** A connection to a key the instance moved away from: a member is told where it went. */
  async function onPreviousKey(conn: RemoteConnection, via: RemoteTransport): Promise<void> {
    const kept = previous.get(via)
    if (kept === undefined || kept.until <= now()) {
      conn.close(CLOSE_CODES.moved, 'moved')
      if (kept !== undefined) {
        previous.delete(via)
        await via.close()
      }
      return
    }
    if (conn.protocol !== TUNNEL_PROTOCOL || admittedMember(state, conn.peerKey) === undefined) {
      conn.close(
        conn.protocol === TUNNEL_PROTOCOL ? CLOSE_CODES.not_a_member : CLOSE_CODES.moved,
        conn.protocol === TUNNEL_PROTOCOL ? 'not a member' : 'moved',
      )
      return
    }
    await pushMove(conn, kept.key)
  }

  /** The handler for a connection's protocol, or `undefined` for one this server does not speak. */
  function handlerFor(conn: RemoteConnection, via: RemoteTransport): Promise<void> | undefined {
    if (via !== transport) return onPreviousKey(conn, via)
    if (conn.protocol === ENROLL_PROTOCOL) return enroll(conn)
    if (conn.protocol === TUNNEL_PROTOCOL) return tunnel(conn, via)
    return undefined
  }

  async function tunnel(conn: RemoteConnection, via: RemoteTransport): Promise<void> {
    const member = admittedMember(state, conn.peerKey)
    if (member === undefined) {
      conn.close(CLOSE_CODES.not_a_member, 'not a member')
      return
    }
    tunnels.set(conn, { peerKey: conn.peerKey, via })
    void conn.closed.then(() => tunnels.delete(conn))
    for (;;) {
      const stream = await conn.acceptStream()
      if (stream === undefined) return
      // Admission is checked per stream too: a member removed while a stream was opening gets nothing.
      const current = admittedMember(state, conn.peerKey)
      if (current === undefined) {
        stream.reset(CLOSE_CODES.revoked)
        conn.close(CLOSE_CODES.revoked, 'revoked')
        return
      }
      options.onTunnelStream(new RemoteStreamDuplex(stream, `remote:${current.member_id}`), current)
    }
  }

  async function acceptLoop(current: RemoteTransport): Promise<void> {
    for (;;) {
      let conn: RemoteConnection | undefined
      try {
        conn = await current.accept()
      } catch (error) {
        if ((current !== transport && !previous.has(current)) || closed) return
        log(`remote: accept failed: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (conn === undefined) return
      const handle = handlerFor(conn, current)
      if (handle === undefined) conn.close(CLOSE_CODES.protocol_error, 'unknown protocol')
      else
        void handle.catch((error: unknown) => {
          log(
            `remote: connection from ${fingerprintOf(conn.peerKey)} failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        })
    }
  }

  void acceptLoop(transport)

  // Keys moved away from before this start keep telling members where the instance went.
  for (const kept of loadPreviousKeys(options.dir, now())) {
    try {
      const endpoint = await options.transport(kept.seed)
      previous.set(endpoint, { key: ed25519FromSeed(kept.seed), until: kept.until })
      void acceptLoop(endpoint)
    } catch (error) {
      log(
        `remote: a key the instance moved away from cannot answer, so devices still on it need the notice by hand: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async function closePrevious(): Promise<void> {
    const endpoints = [...previous.keys()]
    previous.clear()
    await Promise.all(endpoints.map((endpoint) => endpoint.close()))
  }

  function view(member: MemberRecord): MemberView {
    const conn = [...tunnels].find(([, tunnel]) => tunnel.peerKey === member.peer_key)?.[0]
    return {
      member_id: member.member_id,
      kind: member.kind,
      role: member.role,
      label: member.label,
      peer_fingerprint: fingerprintOf(member.peer_key),
      added_at: member.added_at,
      connected: conn !== undefined,
      ...(conn === undefined ? {} : { path: conn.path() }),
    }
  }

  function assertOpen(): void {
    if (closed) throw new RemoteOwnerActionError('remote access is closed', 'closed')
  }

  return {
    status: () => ({
      instance_id: instance.instance_id,
      root_fingerprint: displayFingerprint(instance.root_fp),
      server_key: instance.binding.body.server_key,
      binding_seq: instance.binding.body.binding_seq,
      relay_url: transport.addressHints().relayUrl,
      members: state.members.length,
      pending: pendingRequests(state).length,
    }),
    createInvite(input) {
      assertOpen()
      const invite_id = randomHex(16)
      const secret = new Uint8Array(randomBytes(32))
      const result = commit(
        registerInvite(
          state,
          {
            invite_id,
            kind: input.kind,
            role: input.role,
            label: input.label,
            proof_key: toHex(deriveProofKey(secret)),
            ttl_ms: input.ttlMs,
          },
          now(),
        ),
      )
      if (!result.ok) return ownerRefusal(result, 'create the invite')
      const hints = transport.addressHints()
      const link = buildInviteLink({
        kind: input.kind,
        role: input.role,
        instance_id: instance.instance_id,
        invite_id,
        secret,
        server_key: instance.binding.body.server_key,
        root_fp: instance.root_fp,
        relay_url: hints.relayUrl,
        // With a relay the link names no address of this machine: the relay finds the path.
        addresses: hints.relayUrl === undefined ? hints.addresses : [],
      })
      return { link, invite_id, expires_at: result.value.expires_at }
    },
    pending: () =>
      pendingRequests(state).map(({ invite, request }) => ({
        request_id: request.request_id,
        invite_id: invite.invite_id,
        kind: invite.kind,
        role: invite.role,
        label: request.label,
        invite_label: invite.label,
        peer_fingerprint: fingerprintOf(request.peer_key),
        ...(request.description === undefined ? {} : { description: request.description }),
        requested_at: request.requested_at,
      })),
    async approve(request_id, code) {
      assertOpen()
      const found = pendingRequests(state).find(({ request }) => request.request_id === request_id)
      const result = commit(approveRequest(state, { request_id, code }, now()))
      if (!result.ok) return ownerRefusal(result, 'approve the request')
      let member = result.value
      let grant: RemoteGrant | undefined
      try {
        grant = await options.grant?.(member)
      } catch (error) {
        // A member the app could not equip is not admitted: undo the admission and tell the device.
        commit(revokeMember(state, member.member_id))
        waiters.get(request_id)?.resolve({ type: 'refused', reason: 'grant_failed' })
        throw new RemoteOwnerActionError(
          `the app could not grant ${member.label} access, so it was not admitted: ${error instanceof Error ? error.message : String(error)}`,
          'grant_failed',
        )
      }
      if (grant?.app_ref !== undefined) {
        const withRef = commit(setMemberAppRef(state, member.member_id, grant.app_ref))
        if (withRef.ok) member = withRef.value
      }
      const message: Decision = {
        type: 'approved',
        binding: instance.binding,
        member_id: member.member_id,
        kind: member.kind,
        role: member.role,
        ...(grant?.credential === undefined ? {} : { credential: grant.credential }),
      }
      const waiter = waiters.get(request_id)
      if (waiter !== undefined) waiter.resolve(message)
      else if (found !== undefined)
        deliveries.set(`${found.invite.invite_id}:${member.peer_key}`, {
          message,
          until: now() + DELIVERY_TTL_MS,
        })
      return view(member)
    },
    deny(request_id) {
      assertOpen()
      const result = commit(denyRequest(state, request_id))
      if (!result.ok) return ownerRefusal(result, 'deny the request')
      waiters.get(request_id)?.resolve({ type: 'denied' })
    },
    members: () => state.members.map(view),
    member: (member_id) => state.members.find((member) => member.member_id === member_id),
    revoke(member_id) {
      assertOpen()
      const result = commit(revokeMember(state, member_id))
      if (!result.ok) ownerRefusal(result, 'revoke the member')
    },
    async rebind(kit) {
      assertOpen()
      const moved = rebindRemoteState(options.dir, kit, now(), { previousKeyGraceMs: graceMs })
      instance = moved.instance
      const before = transport
      transport = await options.transport(moved.serverSeed)
      void acceptLoop(transport)
      let notified = 0
      if (graceMs === 0) {
        closeTunnelsOf(undefined, CLOSE_CODES.moved, 'moved')
        await before.close()
      } else {
        const from = ed25519FromSeed(moved.previousSeed)
        previous.set(before, { key: from, until: now() + graceMs })
        const live = [...tunnels].filter(([, tunnel]) => tunnel.via === before)
        const answers = await Promise.all(live.map(([conn]) => pushMove(conn, from)))
        notified = answers.filter(Boolean).length
      }
      return { binding: instance.binding, notice: currentNotice(), notified }
    },
    async unlink() {
      assertOpen()
      const result = commit(removeEveryone(state))
      closeTunnelsOf(undefined, CLOSE_CODES.revoked, 'revoked')
      closed = true
      await closePrevious()
      await transport.close()
      try {
        deleteRemoteState(options.dir)
      } catch (error) {
        throw new RemoteStateError(
          `the tunnel stopped but its identity could not be deleted from ${options.dir}`,
          options.dir,
          { cause: error },
        )
      }
      return { removed: result.ok ? result.value : 0 }
    },
    async close() {
      if (closed) return
      closed = true
      closeTunnelsOf(undefined, CLOSE_CODES.shutdown, 'shutdown')
      for (const waiter of waiters.values()) waiter.resolve({ type: 'refused', reason: 'shutdown' })
      await closePrevious()
      await transport.close()
    },
  }
}
