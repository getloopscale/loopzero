import { createHash, timingSafeEqual } from 'node:crypto'

import { fromHex } from './encoding.js'
import { type InviteKind, NODE_ROLE, ROLE_PATTERN, inviteProof } from './invite.js'
import { type DeviceDescription, verificationCode } from './verification-code.js'

/** A node invite lives ten minutes unless the owner asks for more, and never more than an hour. */
export const DEFAULT_NODE_INVITE_TTL_MS = 10 * 60_000
export const MAX_NODE_INVITE_TTL_MS = 60 * 60_000
/** A member invite lives a day unless the owner asks for more, and never more than a week. */
export const DEFAULT_MEMBER_INVITE_TTL_MS = 24 * 60 * 60_000
export const MAX_MEMBER_INVITE_TTL_MS = 7 * 24 * 60 * 60_000
/** A request waits this long for the owner, whatever its invite's lifetime. */
export const PENDING_REQUEST_TTL_MS = 24 * 60 * 60_000
/** Invites alive at once, open or waiting. */
export const MAX_INVITES = 100
const MAX_LABEL = 128
const MAX_PLATFORM = 64
const MAX_CAPABILITIES = 64
const MAX_CAPABILITY = 128
const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
// C0 controls, DEL, and the C1 range: a label is shown in terminals and pages.
// eslint-disable-next-line no-control-regex -- the point of the pattern is to match controls
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** A redemption waiting for the owner: the key it was made with, fixed before the nonce was drawn. */
export interface PendingRequest {
  readonly request_id: string
  readonly peer_key: string
  readonly label: string
  readonly description?: DeviceDescription
  readonly nonce: string
  readonly requested_at: number
}

export interface InviteRecord {
  readonly invite_id: string
  readonly kind: InviteKind
  readonly role: string
  readonly label: string
  /** Hex HKDF of the link secret; the secret itself is never stored. */
  readonly proof_key: string
  readonly created_at: number
  readonly expires_at: number
  readonly pending?: PendingRequest
  /** Set when a second key redeemed it: no one may use it any more. */
  readonly burned_at?: number
}

export interface MemberRecord {
  readonly member_id: string
  readonly kind: InviteKind
  readonly role: string
  readonly label: string
  readonly peer_key: string
  readonly description?: DeviceDescription
  readonly invite_id: string
  readonly added_at: number
  /** The app's own handle for this member's credential (a paired device id), when it made one. */
  readonly app_ref?: string
}

/**
 * Who may reach an instance, kept by the instance itself: the authority. Pure data; the functions
 * below are its only writers, each returning a new state and the side effects the caller performs.
 */
export interface AuthorityState {
  readonly version: 1
  readonly instance_id: string
  /** Rises on every change of the member list. */
  readonly seq: number
  readonly members: readonly MemberRecord[]
  readonly invites: readonly InviteRecord[]
}

/** A side effect the caller performs after a write. */
export type AuthorityEvent =
  | {
      readonly type: 'request_pending'
      readonly invite_id: string
      readonly request_id: string
      readonly peer_key: string
      readonly label: string
    }
  | {
      readonly type: 'invite_burned'
      readonly invite_id: string
      readonly label: string
      readonly peer_keys: readonly string[]
    }
  | {
      readonly type: 'member_added'
      readonly member_id: string
      readonly peer_key: string
      readonly kind: InviteKind
      readonly role: string
    }
  | {
      readonly type: 'request_denied'
      readonly invite_id: string
      readonly request_id: string
      readonly peer_key: string
    }
  | {
      readonly type: 'member_removed'
      readonly member_id: string
      readonly peer_key: string
      readonly app_ref?: string
    }

export type AuthorityRefusal =
  | 'bad_role'
  | 'bad_ttl'
  | 'bad_label'
  | 'bad_invite_id'
  | 'bad_proof_key'
  | 'duplicate_invite'
  | 'too_many_invites'
  | 'unknown_invite'
  | 'expired'
  | 'burned'
  | 'bad_proof'
  | 'bad_peer_key'
  | 'bad_description'
  | 'already_admitted'
  | 'unknown_request'
  | 'request_expired'
  | 'code_mismatch'
  | 'unknown_member'

/** A refusal still carries a state: burning an invite is a refusal that changes it. */
export type AuthorityResult<T> =
  | {
      readonly ok: true
      readonly state: AuthorityState
      readonly value: T
      readonly events: readonly AuthorityEvent[]
    }
  | {
      readonly ok: false
      readonly state: AuthorityState
      readonly reason: AuthorityRefusal
      readonly events: readonly AuthorityEvent[]
    }

function accepted<T>(
  state: AuthorityState,
  value: T,
  events: readonly AuthorityEvent[] = [],
): AuthorityResult<T> {
  return { ok: true, state, value, events }
}

function refused<T>(
  state: AuthorityState,
  reason: AuthorityRefusal,
  events: readonly AuthorityEvent[] = [],
): AuthorityResult<T> {
  return { ok: false, state, reason, events }
}

export function createAuthorityState(instance_id: string): AuthorityState {
  return { version: 1, instance_id, seq: 0, members: [], invites: [] }
}

/** True for display text a person can read safely: 1 to 128 code units, not blank, no control character. */
export function isValidLabel(label: string): boolean {
  return label.trim() !== '' && label.length <= MAX_LABEL && !CONTROL.test(label)
}

function isValidDescription(description: DeviceDescription): boolean {
  const { platform, capabilities } = description
  if (
    typeof platform !== 'string' ||
    platform === '' ||
    platform.length > MAX_PLATFORM ||
    CONTROL.test(platform)
  )
    return false
  if (!Array.isArray(capabilities) || capabilities.length > MAX_CAPABILITIES) return false
  if (new Set(capabilities).size !== capabilities.length) return false
  return capabilities.every(
    (c) => typeof c === 'string' && c !== '' && c.length <= MAX_CAPABILITY && !CONTROL.test(c),
  )
}

function isLive(invite: InviteRecord, now: number): boolean {
  // A burned invite has no pending request, so it lives to its own expiry, like an open one.
  if (invite.pending !== undefined)
    return now <= invite.pending.requested_at + PENDING_REQUEST_TTL_MS
  return now <= invite.expires_at
}

/** The invites that can still matter at `now`: open and unexpired, waiting within the request lifetime, or burned and not yet expired (kept for display). */
export function dropSpentInvites(state: AuthorityState, now: number): AuthorityState {
  const invites = state.invites.filter((invite) => isLive(invite, now))
  return invites.length === state.invites.length ? state : { ...state, invites }
}

export interface InviteInput {
  readonly invite_id: string
  /** Checked here: an owner's request reaches the authority as text. */
  readonly kind: string
  readonly role: string
  readonly label: string
  readonly proof_key: string
  readonly ttl_ms: number
}

/** Record an invite the owner made. Node invites live at most an hour, member invites a week; at most {@link MAX_INVITES} live at once. */
export function registerInvite(
  state: AuthorityState,
  input: InviteInput,
  now: number,
): AuthorityResult<InviteRecord> {
  const current = dropSpentInvites(state, now)
  const { kind } = input
  if (kind !== 'node' && kind !== 'member') return refused(state, 'bad_role')
  const roleFits =
    kind === 'node'
      ? input.role === NODE_ROLE
      : ROLE_PATTERN.test(input.role) && input.role !== NODE_ROLE
  if (!roleFits) return refused(state, 'bad_role')
  const maxTtl = kind === 'node' ? MAX_NODE_INVITE_TTL_MS : MAX_MEMBER_INVITE_TTL_MS
  if (!Number.isSafeInteger(input.ttl_ms) || input.ttl_ms <= 0 || input.ttl_ms > maxTtl)
    return refused(state, 'bad_ttl')
  if (!isValidLabel(input.label)) return refused(state, 'bad_label')
  if (!HEX32.test(input.invite_id)) return refused(state, 'bad_invite_id')
  if (!HEX64.test(input.proof_key)) return refused(state, 'bad_proof_key')
  if (current.invites.some((invite) => invite.invite_id === input.invite_id))
    return refused(state, 'duplicate_invite')
  if (current.invites.length >= MAX_INVITES) return refused(state, 'too_many_invites')
  const record: InviteRecord = {
    invite_id: input.invite_id,
    kind,
    role: input.role,
    label: input.label,
    proof_key: input.proof_key,
    created_at: now,
    expires_at: now + input.ttl_ms,
  }
  return accepted({ ...current, invites: [...current.invites, record] }, record)
}

export interface RedemptionInput {
  readonly invite_id: string
  readonly peer_key: string
  readonly proof: string
  readonly label: string
  readonly description?: DeviceDescription
}

function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function replaceInvite(state: AuthorityState, invite: InviteRecord): AuthorityState {
  return {
    ...state,
    invites: state.invites.map((item) => (item.invite_id === invite.invite_id ? invite : item)),
  }
}

/**
 * A device's redemption, made over a connection that already authenticated `peer_key`. A valid one
 * becomes a pending request carrying the nonce the instance drew after the key was fixed; nobody is
 * admitted until the owner approves. A retry from the same key answers the same request. A second,
 * different key burns the invite: neither request survives, and the owner is told.
 */
export function redeemInvite(
  state: AuthorityState,
  input: RedemptionInput,
  draw: { readonly nonce: string; readonly request_id: string; readonly now: number },
): AuthorityResult<PendingRequest> {
  const { now } = draw
  const invite = state.invites.find((item) => item.invite_id === input.invite_id)
  if (invite === undefined) return refused(state, 'unknown_invite')
  if (invite.burned_at !== undefined) return refused(state, 'burned')
  if (!HEX64.test(input.peer_key)) return refused(state, 'bad_peer_key')
  const expected = inviteProof(fromHex(invite.proof_key, 32, 'proof_key'), {
    instance_id: state.instance_id,
    invite_id: invite.invite_id,
    peer_key: input.peer_key,
  })
  if (!sameHex(expected, input.proof)) return refused(state, 'bad_proof')
  if (invite.pending !== undefined) {
    if (invite.pending.peer_key === input.peer_key) return accepted(state, invite.pending)
    const { pending: first, ...rest } = invite
    return refused(replaceInvite(state, { ...rest, burned_at: now }), 'burned', [
      {
        type: 'invite_burned',
        invite_id: invite.invite_id,
        label: invite.label,
        peer_keys: [first.peer_key, input.peer_key],
      },
    ])
  }
  if (now > invite.expires_at) return refused(state, 'expired')
  if (!isValidLabel(input.label)) return refused(state, 'bad_label')
  if (input.description !== undefined && !isValidDescription(input.description))
    return refused(state, 'bad_description')
  if (state.members.some((member) => member.peer_key === input.peer_key))
    return refused(state, 'already_admitted')
  const pending: PendingRequest = {
    request_id: draw.request_id,
    peer_key: input.peer_key,
    label: input.label,
    ...(input.description === undefined ? {} : { description: input.description }),
    nonce: draw.nonce,
    requested_at: now,
  }
  return accepted(replaceInvite(state, { ...invite, pending }), pending, [
    {
      type: 'request_pending',
      invite_id: invite.invite_id,
      request_id: pending.request_id,
      peer_key: pending.peer_key,
      label: pending.label,
    },
  ])
}

/** The requests waiting for the owner, with their invite. */
export function pendingRequests(
  state: AuthorityState,
): readonly { readonly invite: InviteRecord; readonly request: PendingRequest }[] {
  return state.invites.flatMap((invite) =>
    invite.pending === undefined ? [] : [{ invite, request: invite.pending }],
  )
}

/** The six digits a pending request shows on the joining device. */
export function requestCode(
  state: AuthorityState,
  invite: InviteRecord,
  request: PendingRequest,
): string {
  return verificationCode({
    instance_id: state.instance_id,
    invite_id: invite.invite_id,
    peer_key: request.peer_key,
    label: request.label,
    description: request.description,
    nonce: request.nonce,
  })
}

function memberIdOf(peerKey: string): string {
  return `m-${createHash('sha256').update(peerKey).digest('hex').slice(0, 12)}`
}

/**
 * Admit a pending request. The owner types the six digits the joining device shows; a mismatch is
 * refused and the request waits, so a typo costs nothing. The member gets the invite's exact role.
 */
export function approveRequest(
  state: AuthorityState,
  input: { readonly request_id: string; readonly code: string },
  now: number,
): AuthorityResult<MemberRecord> {
  const found = pendingRequests(state).find(
    ({ request }) => request.request_id === input.request_id,
  )
  if (found === undefined) return refused(state, 'unknown_request')
  const { invite, request } = found
  if (now > request.requested_at + PENDING_REQUEST_TTL_MS) return refused(state, 'request_expired')
  if (!sameHex(requestCode(state, invite, request), input.code.replace(/\s/g, '')))
    return refused(state, 'code_mismatch')
  const member: MemberRecord = {
    member_id: memberIdOf(request.peer_key),
    kind: invite.kind,
    role: invite.role,
    label: request.label,
    peer_key: request.peer_key,
    ...(request.description === undefined ? {} : { description: request.description }),
    invite_id: invite.invite_id,
    added_at: now,
  }
  const next: AuthorityState = {
    ...state,
    seq: state.seq + 1,
    members: [...state.members, member],
    invites: state.invites.filter((item) => item.invite_id !== invite.invite_id),
  }
  return accepted(next, member, [
    {
      type: 'member_added',
      member_id: member.member_id,
      peer_key: member.peer_key,
      kind: member.kind,
      role: member.role,
    },
  ])
}

/** Refuse a pending request; its invite is spent. */
export function denyRequest(
  state: AuthorityState,
  request_id: string,
): AuthorityResult<PendingRequest> {
  const found = pendingRequests(state).find(({ request }) => request.request_id === request_id)
  if (found === undefined) return refused(state, 'unknown_request')
  const next: AuthorityState = {
    ...state,
    invites: state.invites.filter((item) => item.invite_id !== found.invite.invite_id),
  }
  return accepted(next, found.request, [
    {
      type: 'request_denied',
      invite_id: found.invite.invite_id,
      request_id,
      peer_key: found.request.peer_key,
    },
  ])
}

/** The member a connection's authenticated key belongs to, if it is admitted. */
export function admittedMember(state: AuthorityState, peer_key: string): MemberRecord | undefined {
  return state.members.find((member) => member.peer_key === peer_key)
}

/** Record the app's handle for a member's credential, so revoking the member can revoke it too. */
export function setMemberAppRef(
  state: AuthorityState,
  member_id: string,
  app_ref: string,
): AuthorityResult<MemberRecord> {
  const member = state.members.find((item) => item.member_id === member_id)
  if (member === undefined) return refused(state, 'unknown_member')
  const updated: MemberRecord = { ...member, app_ref }
  return accepted(
    { ...state, members: state.members.map((item) => (item === member ? updated : item)) },
    updated,
  )
}

function removedEvent(member: MemberRecord): AuthorityEvent {
  return {
    type: 'member_removed',
    member_id: member.member_id,
    peer_key: member.peer_key,
    ...(member.app_ref === undefined ? {} : { app_ref: member.app_ref }),
  }
}

/** Remove a member; the caller closes its connections and drops its app credential. */
export function revokeMember(
  state: AuthorityState,
  member_id: string,
): AuthorityResult<MemberRecord> {
  const member = state.members.find((item) => item.member_id === member_id)
  if (member === undefined) return refused(state, 'unknown_member')
  const next: AuthorityState = {
    ...state,
    seq: state.seq + 1,
    members: state.members.filter((item) => item !== member),
  }
  return accepted(next, member, [removedEvent(member)])
}

/** Remove every member and invite (unlinking); one `member_removed` event per member. */
export function removeEveryone(state: AuthorityState): AuthorityResult<number> {
  const next: AuthorityState = { ...state, seq: state.seq + 1, members: [], invites: [] }
  return accepted(next, state.members.length, state.members.map(removedEvent))
}
