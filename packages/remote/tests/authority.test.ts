import { describe, expect, it } from 'vitest'

import {
  admittedMember,
  approveRequest,
  type AuthorityEvent,
  type AuthorityResult,
  type AuthorityState,
  createAuthorityState,
  DEFAULT_MEMBER_INVITE_TTL_MS,
  DEFAULT_NODE_INVITE_TTL_MS,
  denyRequest,
  dropSpentInvites,
  MAX_INVITES,
  MAX_MEMBER_INVITE_TTL_MS,
  MAX_NODE_INVITE_TTL_MS,
  PENDING_REQUEST_TTL_MS,
  pendingRequests,
  redeemInvite,
  registerInvite,
  removeEveryone,
  revokeMember,
  setMemberAppRef,
} from '../src/authority.js'
import { deriveProofKey, inviteProof } from '../src/invite.js'
import { toHex } from '../src/encoding.js'
import { verificationCode } from '../src/verification-code.js'

const INSTANCE = 'f'.repeat(32)
const NOW = 1_800_000_000_000
const SECRET = new Uint8Array(32).fill(4)
const PROOF_KEY = deriveProofKey(SECRET)
const INVITE = 'a'.repeat(32)
const KEY_A = '1'.repeat(64)
const KEY_B = '2'.repeat(64)
const NONCE = '9'.repeat(32)

function ok<T>(result: AuthorityResult<T>): {
  state: AuthorityState
  value: T
  events: readonly AuthorityEvent[]
} {
  if (!result.ok) throw new Error(`refused: ${result.reason}`)
  return result
}

function withInvite(
  kind: 'member' | 'node' = 'node',
  role = kind === 'node' ? 'node' : 'operator',
  ttl = 600_000,
): AuthorityState {
  return ok(
    registerInvite(
      createAuthorityState(INSTANCE),
      { invite_id: INVITE, kind, role, label: 'invite', proof_key: toHex(PROOF_KEY), ttl_ms: ttl },
      NOW,
    ),
  ).state
}

function redeem(
  state: AuthorityState,
  peer = KEY_A,
  extra: { proof?: string; label?: string; at?: number; request_id?: string } = {},
) {
  return redeemInvite(
    state,
    {
      invite_id: INVITE,
      peer_key: peer,
      proof:
        extra.proof ??
        inviteProof(PROOF_KEY, { instance_id: INSTANCE, invite_id: INVITE, peer_key: peer }),
      label: extra.label ?? 'build node',
      description: { platform: 'linux', capabilities: ['worker'] },
    },
    { nonce: NONCE, request_id: extra.request_id ?? 'r'.repeat(32), now: extra.at ?? NOW + 1000 },
  )
}

function codeFor(peer = KEY_A): string {
  return verificationCode({
    instance_id: INSTANCE,
    invite_id: INVITE,
    peer_key: peer,
    label: 'build node',
    description: { platform: 'linux', capabilities: ['worker'] },
    nonce: NONCE,
  })
}

describe('registerInvite', () => {
  it('records an open invite', () => {
    const state = withInvite()
    expect(state.invites).toHaveLength(1)
    expect(state.invites[0]).toMatchObject({
      invite_id: INVITE,
      kind: 'node',
      expires_at: NOW + 600_000,
    })
  })

  const refusals: [string, () => AuthorityResult<unknown>, string][] = [
    [
      'a node invite naming a member role',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'operator',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_role',
    ],
    [
      'a member invite with a malformed role',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'member',
            role: 'Admin!',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_role',
    ],
    [
      'a member invite naming the node role',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'member',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_role',
    ],
    [
      'a node invite over an hour',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: MAX_NODE_INVITE_TTL_MS + 1,
          },
          NOW,
        ),
      'bad_ttl',
    ],
    [
      'a member invite over a week',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'member',
            role: 'guest',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: MAX_MEMBER_INVITE_TTL_MS + 1,
          },
          NOW,
        ),
      'bad_ttl',
    ],
    [
      'a lifetime of zero',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 0,
          },
          NOW,
        ),
      'bad_ttl',
    ],
    [
      'an empty label',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: ' ',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_label',
    ],
    [
      'a label with a control character',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: 'a\u001bb',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_label',
    ],
    [
      'a malformed invite id',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: 'xyz',
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_invite_id',
    ],
    [
      'a malformed proof key',
      () =>
        registerInvite(
          createAuthorityState(INSTANCE),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: 'ab',
            ttl_ms: 1000,
          },
          NOW,
        ),
      'bad_proof_key',
    ],
    [
      'an id already used',
      () =>
        registerInvite(
          withInvite(),
          {
            invite_id: INVITE,
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      'duplicate_invite',
    ],
  ]
  it.each(refusals)('refuses %s', (_name, run, reason) => {
    const result = run()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe(reason)
  })

  it('refuses a new invite once the instance holds the maximum, counting only live ones', () => {
    let state = createAuthorityState(INSTANCE)
    for (let i = 0; i < MAX_INVITES; i++) {
      state = ok(
        registerInvite(
          state,
          {
            invite_id: i.toString(16).padStart(32, '0'),
            kind: 'node',
            role: 'node',
            label: 'x',
            proof_key: toHex(PROOF_KEY),
            ttl_ms: 1000,
          },
          NOW,
        ),
      ).state
    }
    const full = registerInvite(
      state,
      {
        invite_id: 'e'.repeat(32),
        kind: 'node',
        role: 'node',
        label: 'x',
        proof_key: toHex(PROOF_KEY),
        ttl_ms: 1000,
      },
      NOW,
    )
    expect(full.ok ? 'accepted' : full.reason).toBe('too_many_invites')
    const later = registerInvite(
      state,
      {
        invite_id: 'e'.repeat(32),
        kind: 'node',
        role: 'node',
        label: 'x',
        proof_key: toHex(PROOF_KEY),
        ttl_ms: 1000,
      },
      NOW + 2000,
    )
    expect(later.ok).toBe(true)
  })
})

describe('redeemInvite', () => {
  it('records a pending request with the server nonce and admits nobody', () => {
    const { state, value } = ok(redeem(withInvite()))
    expect(value).toMatchObject({ request_id: 'r'.repeat(32), nonce: NONCE, peer_key: KEY_A })
    expect(pendingRequests(state)).toHaveLength(1)
    expect(admittedMember(state, KEY_A)).toBeUndefined()
  })

  it('answers a retry from the same key with the same pending request', () => {
    const first = ok(redeem(withInvite()))
    const again = ok(redeem(first.state, KEY_A, { request_id: 's'.repeat(32) }))
    expect(again.value.request_id).toBe('r'.repeat(32))
    expect(again.state).toBe(first.state)
  })

  it('burns the invite when a second key redeems it, and tells the owner', () => {
    const first = ok(redeem(withInvite()))
    const second = redeem(first.state, KEY_B)
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.reason).toBe('burned')
    expect(second.events).toEqual([
      { type: 'invite_burned', invite_id: INVITE, label: 'invite', peer_keys: [KEY_A, KEY_B] },
    ])
    expect(pendingRequests(second.state)).toHaveLength(0)
    const third = redeem(second.state, KEY_A)
    expect(third.ok ? 'accepted' : third.reason).toBe('burned')
  })

  const refusals: [string, () => AuthorityResult<unknown>, string][] = [
    ['an unknown invite', () => redeem(createAuthorityState(INSTANCE)), 'unknown_invite'],
    ['an expired invite', () => redeem(withInvite(), KEY_A, { at: NOW + 600_001 }), 'expired'],
    ['a wrong proof', () => redeem(withInvite(), KEY_A, { proof: '0'.repeat(64) }), 'bad_proof'],
    [
      'a proof made for another key',
      () =>
        redeem(withInvite(), KEY_A, {
          proof: inviteProof(PROOF_KEY, {
            instance_id: INSTANCE,
            invite_id: INVITE,
            peer_key: KEY_B,
          }),
        }),
      'bad_proof',
    ],
    ['a malformed peer key', () => redeem(withInvite(), 'zz'), 'bad_peer_key'],
    ['a bad label', () => redeem(withInvite(), KEY_A, { label: '' }), 'bad_label'],
  ]
  it.each(refusals)('refuses %s', (_name, run, reason) => {
    const result = run()
    expect(result.ok ? 'accepted' : result.reason).toBe(reason)
  })

  it('refuses a key that is already admitted', () => {
    const approved = ok(
      approveRequest(
        ok(redeem(withInvite())).state,
        { request_id: 'r'.repeat(32), code: codeFor() },
        NOW + 2000,
      ),
    ).state
    const again = registerInvite(
      approved,
      {
        invite_id: 'b'.repeat(32),
        kind: 'node',
        role: 'node',
        label: 'x',
        proof_key: toHex(PROOF_KEY),
        ttl_ms: 1000,
      },
      NOW + 2000,
    )
    const result = redeemInvite(
      ok(again).state,
      {
        invite_id: 'b'.repeat(32),
        peer_key: KEY_A,
        proof: inviteProof(PROOF_KEY, {
          instance_id: INSTANCE,
          invite_id: 'b'.repeat(32),
          peer_key: KEY_A,
        }),
        label: 'x',
      },
      { nonce: NONCE, request_id: 't'.repeat(32), now: NOW + 2500 },
    )
    expect(result.ok ? 'accepted' : result.reason).toBe('already_admitted')
  })

  it('refuses a malformed node description', () => {
    const result = redeemInvite(
      withInvite(),
      {
        invite_id: INVITE,
        peer_key: KEY_A,
        proof: inviteProof(PROOF_KEY, {
          instance_id: INSTANCE,
          invite_id: INVITE,
          peer_key: KEY_A,
        }),
        label: 'x',
        description: { platform: 'linux', capabilities: ['a', 'a'] },
      },
      { nonce: NONCE, request_id: 'r'.repeat(32), now: NOW },
    )
    expect(result.ok ? 'accepted' : result.reason).toBe('bad_description')
  })
})

describe('approveRequest', () => {
  it('admits the key with the invite role when the owner types the code the node shows', () => {
    const pending = ok(redeem(withInvite('member', 'guest'))).state
    const { state, value } = ok(
      approveRequest(pending, { request_id: 'r'.repeat(32), code: codeFor() }, NOW + 2000),
    )
    expect(value).toMatchObject({
      kind: 'member',
      role: 'guest',
      peer_key: KEY_A,
      label: 'build node',
    })
    expect(admittedMember(state, KEY_A)?.role).toBe('guest')
    expect(state.invites).toHaveLength(0)
    expect(state.seq).toBe(pending.seq + 1)
  })

  it('accepts the code with spaces around or inside it', () => {
    const code = codeFor()
    const result = approveRequest(
      ok(redeem(withInvite())).state,
      { request_id: 'r'.repeat(32), code: ` ${code.slice(0, 3)} ${code.slice(3)} ` },
      NOW + 2000,
    )
    expect(result.ok).toBe(true)
  })

  it('refuses a code that does not match and keeps the request', () => {
    const pending = ok(redeem(withInvite())).state
    const wrong = codeFor() === '000000' ? '000001' : '000000'
    const result = approveRequest(pending, { request_id: 'r'.repeat(32), code: wrong }, NOW + 2000)
    expect(result.ok ? 'accepted' : result.reason).toBe('code_mismatch')
    expect(pendingRequests(result.state)).toHaveLength(1)
  })

  it('refuses an unknown request and a request older than its lifetime', () => {
    const pending = ok(redeem(withInvite())).state
    const unknown = approveRequest(pending, { request_id: 'x'.repeat(32), code: codeFor() }, NOW)
    expect(unknown.ok ? 'accepted' : unknown.reason).toBe('unknown_request')
    const stale = approveRequest(
      pending,
      { request_id: 'r'.repeat(32), code: codeFor() },
      NOW + 1000 + PENDING_REQUEST_TTL_MS + 1,
    )
    expect(stale.ok ? 'accepted' : stale.reason).toBe('request_expired')
  })
})

describe('denyRequest', () => {
  it('drops the request and spends the invite', () => {
    const { state } = ok(denyRequest(ok(redeem(withInvite())).state, 'r'.repeat(32)))
    expect(state.invites).toHaveLength(0)
    const result = denyRequest(state, 'r'.repeat(32))
    expect(result.ok ? 'accepted' : result.reason).toBe('unknown_request')
  })
})

describe('revokeMember and removeEveryone', () => {
  function admitted(): AuthorityState {
    const pending = ok(redeem(withInvite())).state
    const state = ok(
      approveRequest(pending, { request_id: 'r'.repeat(32), code: codeFor() }, NOW + 2000),
    ).state
    return ok(setMemberAppRef(state, state.members[0]!.member_id, 'device-1')).state
  }

  it('removes the member and asks to disconnect its key and drop its app credential', () => {
    const state = admitted()
    const member = state.members[0]!
    const result = ok(revokeMember(state, member.member_id))
    expect(admittedMember(result.state, KEY_A)).toBeUndefined()
    expect(result.events).toEqual([
      { type: 'member_removed', member_id: member.member_id, peer_key: KEY_A, app_ref: 'device-1' },
    ])
    expect(result.state.seq).toBe(state.seq + 1)
  })

  it('refuses an unknown member', () => {
    const result = revokeMember(admitted(), 'nobody')
    expect(result.ok ? 'accepted' : result.reason).toBe('unknown_member')
    const ref = setMemberAppRef(admitted(), 'nobody', 'x')
    expect(ref.ok ? 'accepted' : ref.reason).toBe('unknown_member')
  })

  it('removes every member and invite at once', () => {
    const state = ok(
      registerInvite(
        admitted(),
        {
          invite_id: 'c'.repeat(32),
          kind: 'node',
          role: 'node',
          label: 'x',
          proof_key: toHex(PROOF_KEY),
          ttl_ms: 1000,
        },
        NOW + 2000,
      ),
    ).state
    const result = ok(removeEveryone(state))
    expect(result.state.members).toEqual([])
    expect(result.state.invites).toEqual([])
    expect(result.events.map((event) => event.type)).toEqual(['member_removed'])
  })
})

describe('dropSpentInvites', () => {
  it('drops expired and burned invites but keeps a live pending request', () => {
    const pending = ok(redeem(withInvite())).state
    expect(dropSpentInvites(pending, NOW + 600_001).invites).toHaveLength(1)
    expect(dropSpentInvites(pending, NOW + 1000 + PENDING_REQUEST_TTL_MS + 1).invites).toHaveLength(
      0,
    )
    expect(dropSpentInvites(withInvite(), NOW + 600_001).invites).toHaveLength(0)
    const burned = redeem(ok(redeem(withInvite())).state, KEY_B).state
    expect(dropSpentInvites(burned, NOW + 600_001).invites).toHaveLength(0)
    expect(dropSpentInvites(burned, NOW + 2000).invites).toHaveLength(1)
  })
})

describe('authority boundaries', () => {
  const register = (
    input: Partial<Parameters<typeof registerInvite>[1]>,
    state = createAuthorityState(INSTANCE),
    at = NOW,
  ) =>
    registerInvite(
      state,
      {
        invite_id: INVITE,
        kind: 'node',
        role: 'node',
        label: 'x',
        proof_key: toHex(PROOF_KEY),
        ttl_ms: 1000,
        ...input,
      },
      at,
    )
  const reasonOf = (result: AuthorityResult<unknown>): string =>
    result.ok ? 'accepted' : result.reason

  /** A state with two admitted members, KEY_A from INVITE and KEY_B from a second invite. */
  function twoMembers(): AuthorityState {
    const first = ok(
      approveRequest(
        ok(redeem(withInvite())).state,
        { request_id: 'r'.repeat(32), code: codeFor() },
        NOW + 2000,
      ),
    ).state
    const other = 'b'.repeat(32)
    const invited = ok(register({ invite_id: other }, first, NOW + 2000)).state
    const pending = ok(
      redeemInvite(
        invited,
        {
          invite_id: other,
          peer_key: KEY_B,
          proof: inviteProof(PROOF_KEY, {
            instance_id: INSTANCE,
            invite_id: other,
            peer_key: KEY_B,
          }),
          label: 'second',
        },
        { nonce: NONCE, request_id: 's'.repeat(32), now: NOW + 2100 },
      ),
    ).state
    const code = verificationCode({
      instance_id: INSTANCE,
      invite_id: other,
      peer_key: KEY_B,
      label: 'second',
      nonce: NONCE,
    })
    return ok(approveRequest(pending, { request_id: 's'.repeat(32), code }, NOW + 2200)).state
  }

  it('keeps the documented lifetimes', () => {
    expect(DEFAULT_NODE_INVITE_TTL_MS).toBe(600_000)
    expect(MAX_NODE_INVITE_TTL_MS).toBe(3_600_000)
    expect(DEFAULT_MEMBER_INVITE_TTL_MS).toBe(86_400_000)
    expect(MAX_MEMBER_INVITE_TTL_MS).toBe(604_800_000)
  })

  it('starts empty, and an accepted write reports no event it did not cause', () => {
    expect(createAuthorityState(INSTANCE)).toEqual({
      version: 1,
      instance_id: INSTANCE,
      seq: 0,
      members: [],
      invites: [],
    })
    expect(ok(register({})).events).toEqual([])
    const refused = register({ ttl_ms: 0 })
    expect(refused.events).toEqual([])
  })

  it.each([
    ['a node invite of exactly an hour', { ttl_ms: MAX_NODE_INVITE_TTL_MS }, 'accepted'],
    [
      'a member invite of exactly a week',
      { kind: 'member' as const, role: 'guest', ttl_ms: MAX_MEMBER_INVITE_TTL_MS },
      'accepted',
    ],
    [
      'a member invite of a week and a millisecond',
      { kind: 'member' as const, role: 'guest', ttl_ms: MAX_MEMBER_INVITE_TTL_MS + 1 },
      'bad_ttl',
    ],
    ['a lifetime that is not a whole number', { ttl_ms: 1000.5 }, 'bad_ttl'],
    ['a negative lifetime', { ttl_ms: -1 }, 'bad_ttl'],
    ['an unknown kind', { kind: 'robot' as never, role: 'operator' }, 'bad_role'],
    ['a label of 128 characters', { label: 'x'.repeat(128) }, 'accepted'],
    ['a label of 129 characters', { label: 'x'.repeat(129) }, 'bad_label'],
    ['a label with a NUL', { label: 'a\u0000' }, 'bad_label'],
    ['a label with DEL', { label: 'a\u007f' }, 'bad_label'],
    ['a label with a C1 control', { label: 'a\u009f' }, 'bad_label'],
    ['a label with a no-break space', { label: 'a b' }, 'accepted'],
    ['an invite id in capitals', { invite_id: 'A'.repeat(32) }, 'bad_invite_id'],
    ['an invite id one digit long', { invite_id: 'a'.repeat(33) }, 'bad_invite_id'],
    ['an invite id one digit short', { invite_id: 'a'.repeat(31) }, 'bad_invite_id'],
    ['a proof key one digit long', { proof_key: `${toHex(PROOF_KEY)}0` }, 'bad_proof_key'],
    ['a proof key with a prefix', { proof_key: `x${toHex(PROOF_KEY).slice(1)}` }, 'bad_proof_key'],
  ])('registerInvite on %s answers %s', (_name, input, expected) => {
    expect(reasonOf(register(input))).toBe(expected)
  })

  const redeemWith = (description: unknown, peer = KEY_A) =>
    redeemInvite(
      withInvite(),
      {
        invite_id: INVITE,
        peer_key: peer,
        proof: inviteProof(PROOF_KEY, { instance_id: INSTANCE, invite_id: INVITE, peer_key: peer }),
        label: 'x',
        description: description as never,
      },
      { nonce: NONCE, request_id: 'r'.repeat(32), now: NOW },
    )

  it.each([
    [
      'a platform of 64 characters and 64 capabilities of 128',
      {
        platform: 'p'.repeat(64),
        capabilities: Array.from({ length: 64 }, (_, i) => `${i}`.padEnd(128, 'c')),
      },
      'accepted',
    ],
    ['no capabilities', { platform: 'linux', capabilities: [] }, 'accepted'],
    ['a platform that is not text', { platform: 7, capabilities: [] }, 'bad_description'],
    ['an empty platform', { platform: '', capabilities: [] }, 'bad_description'],
    [
      'a platform of 65 characters',
      { platform: 'p'.repeat(65), capabilities: [] },
      'bad_description',
    ],
    [
      'a platform with a control character',
      { platform: 'lin\u001bux', capabilities: [] },
      'bad_description',
    ],
    [
      'capabilities that are not a list',
      { platform: 'linux', capabilities: 'worker' },
      'bad_description',
    ],
    [
      '65 capabilities',
      { platform: 'linux', capabilities: Array.from({ length: 65 }, (_, i) => `c${i}`) },
      'bad_description',
    ],
    [
      'a capability that is not text',
      { platform: 'linux', capabilities: ['worker', 3] },
      'bad_description',
    ],
    [
      'a capability that only looks like text',
      { platform: 'linux', capabilities: [{ length: 6 }] },
      'bad_description',
    ],
    ['an empty capability', { platform: 'linux', capabilities: ['worker', ''] }, 'bad_description'],
    [
      'a capability of 129 characters',
      { platform: 'linux', capabilities: ['c'.repeat(129)] },
      'bad_description',
    ],
    [
      'a capability with a control character',
      { platform: 'linux', capabilities: ['work\u0085er'] },
      'bad_description',
    ],
  ])('redeemInvite with %s answers %s', (_name, description, expected) => {
    expect(reasonOf(redeemWith(description))).toBe(expected)
  })

  it.each([
    ['a peer key in capitals', 'A'.repeat(64)],
    ['a peer key one digit long', '1'.repeat(65)],
    ['a peer key one digit short', '1'.repeat(63)],
  ])('redeemInvite refuses %s', (_name, peer) => {
    expect(reasonOf(redeemWith(undefined, peer))).toBe('bad_peer_key')
  })

  it('refuses a proof of another length and a proof made for another instance', () => {
    expect(
      reasonOf(
        redeem(withInvite(), KEY_A, {
          proof: inviteProof(PROOF_KEY, {
            instance_id: INSTANCE,
            invite_id: INVITE,
            peer_key: KEY_A,
          }).slice(1),
        }),
      ),
    ).toBe('bad_proof')
    const elsewhere = inviteProof(PROOF_KEY, {
      instance_id: 'e'.repeat(32),
      invite_id: INVITE,
      peer_key: KEY_A,
    })
    expect(reasonOf(redeem(withInvite(), KEY_A, { proof: elsewhere }))).toBe('bad_proof')
  })

  it('takes a redemption at the last millisecond of the invite and refuses the next one', () => {
    expect(reasonOf(redeem(withInvite(), KEY_A, { at: NOW + 600_000 }))).toBe('accepted')
    expect(reasonOf(redeem(withInvite(), KEY_A, { at: NOW + 600_001 }))).toBe('expired')
  })

  it('tells the owner about a pending request, carrying the description only when the device gave one', () => {
    const described = ok(redeem(withInvite()))
    expect(described.events).toEqual([
      {
        type: 'request_pending',
        invite_id: INVITE,
        request_id: 'r'.repeat(32),
        peer_key: KEY_A,
        label: 'build node',
      },
    ])
    expect(described.value.description).toEqual({ platform: 'linux', capabilities: ['worker'] })
    const bare = ok(redeemWith(undefined))
    expect('description' in bare.value).toBe(false)
    const code = verificationCode({
      instance_id: INSTANCE,
      invite_id: INVITE,
      peer_key: KEY_A,
      label: 'x',
      nonce: NONCE,
    })
    const member = ok(
      approveRequest(bare.state, { request_id: 'r'.repeat(32), code }, NOW + 10),
    ).value
    expect('description' in member).toBe(false)
  })

  it('admits under a member id derived from the key, and tells the caller what it admitted', () => {
    const pending = ok(redeem(withInvite('member', 'guest'))).state
    const result = ok(
      approveRequest(pending, { request_id: 'r'.repeat(32), code: codeFor() }, NOW + 2000),
    )
    expect(result.value.member_id).toBe('m-3138bb9bc78d')
    expect(result.value).toMatchObject({
      invite_id: INVITE,
      added_at: NOW + 2000,
      description: { platform: 'linux', capabilities: ['worker'] },
    })
    expect(result.events).toEqual([
      {
        type: 'member_added',
        member_id: 'm-3138bb9bc78d',
        peer_key: KEY_A,
        kind: 'member',
        role: 'guest',
      },
    ])
  })

  it('approves a request at the last millisecond of its lifetime, and refuses a code of another length', () => {
    const pending = ok(redeem(withInvite())).state
    expect(
      reasonOf(
        approveRequest(
          pending,
          { request_id: 'r'.repeat(32), code: codeFor() },
          NOW + 1000 + PENDING_REQUEST_TTL_MS,
        ),
      ),
    ).toBe('accepted')
    expect(
      reasonOf(
        approveRequest(
          pending,
          { request_id: 'r'.repeat(32), code: codeFor().slice(1) },
          NOW + 2000,
        ),
      ),
    ).toBe('code_mismatch')
  })

  it('touches only the invite and the member it is about', () => {
    const state = twoMembers()
    expect(state.members.map((member) => member.peer_key)).toEqual([KEY_A, KEY_B])
    expect(admittedMember(state, KEY_B)?.label).toBe('second')
    expect(admittedMember(state, '3'.repeat(64))).toBeUndefined()
    const second = state.members[1]!
    const tagged = ok(setMemberAppRef(state, second.member_id, 'device-2')).state
    expect(tagged.members.map((member) => member.app_ref)).toEqual([undefined, 'device-2'])
    const revoked = ok(revokeMember(tagged, second.member_id))
    expect(revoked.state.members.map((member) => member.peer_key)).toEqual([KEY_A])
    expect(revoked.events).toEqual([
      { type: 'member_removed', member_id: second.member_id, peer_key: KEY_B, app_ref: 'device-2' },
    ])
    const first = state.members[0]!
    expect(ok(revokeMember(state, first.member_id)).events).toStrictEqual([
      { type: 'member_removed', member_id: first.member_id, peer_key: KEY_A },
    ])
    const everyone = ok(removeEveryone(tagged))
    expect(everyone.value).toBe(2)
    expect(everyone.events).toEqual([
      { type: 'member_removed', member_id: first.member_id, peer_key: KEY_A },
      { type: 'member_removed', member_id: second.member_id, peer_key: KEY_B, app_ref: 'device-2' },
    ])
    expect(everyone.state.seq).toBe(tagged.seq + 1)
  })

  it('refuses an admitted key on any invite, whichever member holds it', () => {
    const state = ok(register({ invite_id: 'c'.repeat(32) }, twoMembers(), NOW + 3000)).state
    const result = redeemInvite(
      state,
      {
        invite_id: 'c'.repeat(32),
        peer_key: KEY_B,
        proof: inviteProof(PROOF_KEY, {
          instance_id: INSTANCE,
          invite_id: 'c'.repeat(32),
          peer_key: KEY_B,
        }),
        label: 'x',
      },
      { nonce: NONCE, request_id: 'u'.repeat(32), now: NOW + 3100 },
    )
    expect(reasonOf(result)).toBe('already_admitted')
  })

  it('approves and denies one request while another invite stays open', () => {
    const withOther = ok(
      register({ invite_id: 'd'.repeat(32) }, ok(redeem(withInvite())).state, NOW + 1500),
    ).state
    expect(
      ok(
        approveRequest(withOther, { request_id: 'r'.repeat(32), code: codeFor() }, NOW + 2000),
      ).state.invites.map((invite) => invite.invite_id),
    ).toEqual(['d'.repeat(32)])
    const denied = ok(denyRequest(withOther, 'r'.repeat(32)))
    expect(denied.state.invites.map((invite) => invite.invite_id)).toEqual(['d'.repeat(32)])
    expect(denied.events).toEqual([
      { type: 'request_denied', invite_id: INVITE, request_id: 'r'.repeat(32), peer_key: KEY_A },
    ])
    expect(denied.value.peer_key).toBe(KEY_A)
  })

  it('denies the request it names among several', () => {
    const one = ok(redeem(withInvite())).state
    const other = 'd'.repeat(32)
    const two = ok(register({ invite_id: other }, one, NOW + 1500)).state
    const both = ok(
      redeemInvite(
        two,
        {
          invite_id: other,
          peer_key: KEY_B,
          proof: inviteProof(PROOF_KEY, {
            instance_id: INSTANCE,
            invite_id: other,
            peer_key: KEY_B,
          }),
          label: 'x',
        },
        { nonce: NONCE, request_id: 's'.repeat(32), now: NOW + 1600 },
      ),
    ).state
    const denied = ok(denyRequest(both, 's'.repeat(32)))
    expect(denied.value.peer_key).toBe(KEY_B)
    expect(denied.state.invites.map((invite) => invite.invite_id)).toEqual([INVITE])
  })

  it('keeps every invite alive up to and including its last millisecond, and returns the same state when nothing is spent', () => {
    const open = withInvite()
    expect(dropSpentInvites(open, NOW + 600_000)).toBe(open)
    const pending = ok(redeem(withInvite())).state
    expect(dropSpentInvites(pending, NOW + 1000 + PENDING_REQUEST_TTL_MS).invites).toHaveLength(1)
    const burned = redeem(pending, KEY_B).state
    expect(dropSpentInvites(burned, NOW + 600_000).invites).toHaveLength(1)
  })
})
