import { describe, expect, it } from 'vitest'

import { RemoteProtocolError } from '../src/errors.js'
import {
  buildInviteLink,
  deriveProofKey,
  inviteProof,
  parseInviteLink,
  type InviteLink,
} from '../src/invite.js'
import { generateNonce, verificationCode } from '../src/verification-code.js'

const LINK: InviteLink = {
  kind: 'node',
  role: 'node',
  instance_id: '1'.repeat(32),
  invite_id: '2'.repeat(32),
  secret: new Uint8Array(32).fill(3),
  server_key: '4'.repeat(64),
  root_fp: '5'.repeat(64),
  relay_url: 'https://relay.example.org/',
  addresses: [],
}

function withRelay(url: string): string {
  return buildInviteLink(LINK).replace(/relay=[^&]+/, `relay=${encodeURIComponent(url)}`)
}

describe('invite links', () => {
  it('round-trips every field, the secret living in the fragment', () => {
    const text = buildInviteLink(LINK)
    expect(text.startsWith('loopzero-remote://join#')).toBe(true)
    expect(parseInviteLink(text)).toEqual(LINK)
  })

  it('carries direct addresses only when given', () => {
    const text = buildInviteLink({
      ...LINK,
      relay_url: undefined,
      addresses: ['10.0.0.2:4433', '[::1]:4433'],
    })
    expect(parseInviteLink(text)).toEqual({
      ...LINK,
      relay_url: undefined,
      addresses: ['10.0.0.2:4433', '[::1]:4433'],
    })
  })

  /** The link with one field's raw value replaced, or appended when it is absent. */
  function withField(key: string, raw: string, base: InviteLink = LINK): string {
    const text = buildInviteLink(base)
    const pattern = new RegExp(`([#&])${key}=[^&]*`)
    return pattern.test(text) ? text.replace(pattern, `$1${key}=${raw}`) : `${text}&${key}=${raw}`
  }
  const MEMBER: InviteLink = { ...LINK, kind: 'member', role: 'operator' }

  // Built inside each case, so a link that fails to build fails that case rather than the file.
  const bad: [string, () => string, string, string][] = [
    [
      'another scheme',
      () => buildInviteLink(LINK).replace('loopzero-remote:', 'https:'),
      'scheme',
      'it must start with loopzero-remote://join#',
    ],
    [
      'a query',
      () => buildInviteLink(LINK).replace('join#', 'join?x=1#'),
      'scheme',
      'it must start with loopzero-remote://join#',
    ],
    ['an unknown field', () => `${buildInviteLink(LINK)}&x=1`, 'x', 'unknown field x'],
    ['a field with no value sign', () => `${buildInviteLink(LINK)}&x`, 'x', 'unknown field x'],
    [
      'a repeated field',
      () => `${buildInviteLink(LINK)}&k=${'4'.repeat(64)}`,
      'k',
      'field k appears twice',
    ],
    [
      'a value that is not URL-encoded',
      () => withField('role', '%E0%A4%A'),
      'role',
      'field role is not URL-encoded',
    ],
    [
      'a missing field',
      () => buildInviteLink(LINK).replace(/&k=[0-9a-f]+/, ''),
      'k',
      'field k is missing',
    ],
    ['an unknown version', () => withField('v', '2'), 'v', 'unknown version 2'],
    [
      'an invite field without a secret',
      () => withField('i', '2'.repeat(32)),
      'i',
      'field i must be <invite id>.<secret>',
    ],
    [
      'a short secret',
      () => buildInviteLink(LINK).replace(/i=([0-9a-f]+)\.[^&]+/, 'i=$1.AAAA'),
      'i',
      'secret must be 32 bytes, got 3',
    ],
    ['an unknown kind', () => withField('kind', 'robot'), 'kind', 'unknown kind robot'],
    [
      'a node link naming another role',
      () => withField('role', 'operator'),
      'role',
      'role operator does not fit a node invite',
    ],
    [
      'a member link naming the node role',
      () => withField('role', 'node', MEMBER),
      'role',
      'role node does not fit a member invite',
    ],
    [
      'a member role ending in a symbol',
      () => withField('role', 'op!', MEMBER),
      'role',
      'role op! does not fit a member invite',
    ],
    [
      'a member role starting with a symbol',
      () => withField('role', '!op', MEMBER),
      'role',
      'role !op does not fit a member invite',
    ],
    [
      'an instance id in capitals',
      () => withField('n', 'A'.repeat(32)),
      'n',
      'the instance id must be 32 lowercase hex',
    ],
    [
      'an instance id one digit short',
      () => withField('n', '1'.repeat(31)),
      'n',
      'the instance id must be 32 lowercase hex',
    ],
    [
      'an invite id one digit long',
      () => buildInviteLink(LINK).replace(/i=[0-9a-f]+\./, `i=${'2'.repeat(33)}.`),
      'i',
      'the invite id must be 32 lowercase hex',
    ],
    [
      'a server key one digit short',
      () => withField('k', '4'.repeat(63)),
      'k',
      'the server key must be 64 lowercase hex',
    ],
    [
      'a server key one digit long',
      () => withField('k', '4'.repeat(65)),
      'k',
      'the server key must be 64 lowercase hex',
    ],
    [
      'a server key with a prefix',
      () => withField('k', `x${'4'.repeat(64)}`),
      'k',
      'the server key must be 64 lowercase hex',
    ],
    [
      'a root fingerprint in capitals',
      () => withField('r', 'F'.repeat(64)),
      'r',
      'the root fingerprint must be 64 lowercase hex',
    ],
    [
      'a relay that is not a URL',
      () => withRelay('relay example'),
      'relay',
      'the relay is not a URL',
    ],
    [
      'a relay over ftp',
      () => withRelay('ftp://relay.example.org/'),
      'relay',
      'the relay must be an http(s) URL',
    ],
    [
      'a relay with a user name',
      () => withRelay('https://u@relay.example.org/'),
      'relay',
      'the relay URL may not carry credentials',
    ],
    [
      'a relay with a password only',
      () => withRelay('https://:p@relay.example.org/'),
      'relay',
      'the relay URL may not carry credentials',
    ],
    [
      'a relay with a query',
      () => withRelay('https://relay.example.org/?x=1'),
      'relay',
      'the relay URL may not carry a query or a fragment',
    ],
    [
      'a relay with a fragment',
      () => withRelay('https://relay.example.org/#x'),
      'relay',
      'the relay URL may not carry a query or a fragment',
    ],
    [
      'an address with no port',
      () => withField('addr', '10.0.0.2'),
      'addr',
      'malformed address 10.0.0.2',
    ],
    [
      'an address with text around it',
      () => withField('addr', encodeURIComponent('x10.0.0.2:4433')),
      'addr',
      'malformed address x10.0.0.2:4433',
    ],
    [
      'an address followed by text',
      () => withField('addr', encodeURIComponent('10.0.0.2:4433x')),
      'addr',
      'malformed address 10.0.0.2:4433x',
    ],
    [
      'no relay and no address',
      () => buildInviteLink(LINK).replace(/&relay=[^&]+/, ''),
      'relay',
      'it names neither a relay nor an address',
    ],
    [
      'no relay and an empty address list',
      () => `${buildInviteLink(LINK).replace(/&relay=[^&]+/, '')}&addr=`,
      'relay',
      'it names neither a relay nor an address',
    ],
  ]
  it.each(bad)('refuses %s, naming the field', (_name, text, field, message) => {
    const link = text()
    expect(() => parseInviteLink(link)).toThrow(RemoteProtocolError)
    expect(() => parseInviteLink(link)).toThrow(
      expect.objectContaining({ field, message: `invite link: ${message}` }),
    )
  })

  const unbuildable: [string, InviteLink, string][] = [
    ['an unknown kind', { ...LINK, kind: 'robot' as never }, 'kind'],
    ['a node invite naming another role', { ...LINK, role: 'operator' }, 'role'],
    ['a member invite naming the node role', { ...MEMBER, role: 'node' }, 'role'],
    ['a malformed instance id', { ...LINK, instance_id: 'x' }, 'n'],
    ['a malformed invite id', { ...LINK, invite_id: 'x' }, 'i'],
    ['a 31-byte secret', { ...LINK, secret: new Uint8Array(31) }, 'i'],
    ['a 33-byte secret', { ...LINK, secret: new Uint8Array(33) }, 'i'],
    ['a malformed server key', { ...LINK, server_key: 'x' }, 'k'],
    ['a malformed root fingerprint', { ...LINK, root_fp: 'x' }, 'r'],
    ['a relay with credentials', { ...LINK, relay_url: 'https://u:p@relay.example.org/' }, 'relay'],
    ['a malformed address', { ...LINK, addresses: ['nowhere'] }, 'addr'],
    ['neither a relay nor an address', { ...LINK, relay_url: undefined }, 'relay'],
  ]
  it.each(unbuildable)('refuses to build a link with %s', (_name, link, field) => {
    expect(() => buildInviteLink(link)).toThrow(
      expect.objectContaining({ name: 'RemoteProtocolError', field }),
    )
  })

  it('accepts addresses with multi-digit parts and normalizes the relay URL', () => {
    const text = buildInviteLink({
      ...LINK,
      relay_url: 'https://relay.example.org',
      addresses: ['10.20.30.40:4433'],
    })
    expect(parseInviteLink(text)).toMatchObject({
      relay_url: 'https://relay.example.org/',
      addresses: ['10.20.30.40:4433'],
    })
  })

  it('accepts a member link with a role name, http relays, an IPv6 address and surrounding blanks', () => {
    const text = buildInviteLink({
      ...MEMBER,
      relay_url: 'http://relay:3340',
      addresses: ['[fe80::1]:4433'],
    })
    expect(text).toContain('addr=')
    expect(parseInviteLink(`  ${text}\n`)).toEqual({
      ...MEMBER,
      relay_url: 'http://relay:3340/',
      addresses: ['[fe80::1]:4433'],
    })
    expect(parseInviteLink(withField('role', 'ops_team-2', MEMBER)).role).toBe('ops_team-2')
  })

  it('leaves the address field out when there is none', () => {
    expect(buildInviteLink(LINK)).not.toContain('addr=')
  })

  it('names the refused part in the message', () => {
    expect(() => parseInviteLink(withRelay('https://relay.example.org/?x=1'))).toThrow(
      'invite link: the relay URL may not carry a query or a fragment',
    )
    expect(() => parseInviteLink(withField('addr', '10.0.0.2'))).toThrow(
      'invite link: malformed address 10.0.0.2',
    )
    expect(() => parseInviteLink(`${buildInviteLink(LINK)}&x=1`)).toThrow(
      'invite link: unknown field x',
    )
    expect(() => parseInviteLink(buildInviteLink(LINK).replace(/&k=[0-9a-f]+/, ''))).toThrow(
      'invite link: field k is missing',
    )
  })
})

describe('inviteProof', () => {
  const key = (): Uint8Array => deriveProofKey(LINK.secret)
  const parts = {
    instance_id: LINK.instance_id,
    invite_id: LINK.invite_id,
    peer_key: '6'.repeat(64),
  }

  it('is a keyed digest that changes with the peer key and with the secret', () => {
    const proof = inviteProof(key(), parts)
    expect(proof).toMatch(/^[0-9a-f]{64}$/)
    expect(inviteProof(key(), { ...parts, peer_key: '7'.repeat(64) })).not.toBe(proof)
    expect(inviteProof(deriveProofKey(new Uint8Array(32).fill(9)), parts)).not.toBe(proof)
  })

  it('keeps the derivation and the proof of version 1 of the wire format', () => {
    // Both ends must agree across releases, so the digests are pinned.
    expect(Buffer.from(key()).toString('hex')).toBe(
      'd7f59c10343a7b62e9ed12ed374f3eb7feab779eb08aed0be45363f524f6736d',
    )
    expect(inviteProof(key(), parts)).toBe(
      '59ab03400d67ef69ba625b159c26a433178e51c2df1acc168bf3c63c68f33ae2',
    )
  })

  it('derives a proof key that is not the secret', () => {
    expect(key()).toHaveLength(32)
    expect(key()).not.toEqual(LINK.secret)
  })
})

describe('verificationCode', () => {
  const input = {
    instance_id: LINK.instance_id,
    invite_id: LINK.invite_id,
    peer_key: '6'.repeat(64),
    label: 'build node',
    description: { platform: 'linux', capabilities: ['worker'] },
    nonce: '8'.repeat(32),
  }

  it('is six decimal digits, stable for one input', () => {
    expect(verificationCode(input)).toMatch(/^\d{6}$/)
    expect(verificationCode(input)).toBe(verificationCode({ ...input }))
  })

  it('keeps the digits of version 1 of the wire format, leading zeros included', () => {
    expect(verificationCode(input)).toBe('822099')
    expect(verificationCode({ ...input, description: undefined })).toBe('607260')
    expect(
      verificationCode({ ...input, description: undefined, nonce: '1'.padStart(32, '0') }),
    ).toBe('038043')
  })

  it('draws a fresh 128-bit nonce each time', () => {
    const nonce = generateNonce()
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(generateNonce()).not.toBe(nonce)
  })

  it('changes with the nonce the server draws after the key is fixed', () => {
    const codes = new Set(
      Array.from({ length: 20 }, (_, i) =>
        verificationCode({ ...input, nonce: i.toString(16).padStart(32, '0') }),
      ),
    )
    expect(codes.size).toBeGreaterThan(15)
  })

  it('changes with the peer key and with the description', () => {
    expect(verificationCode({ ...input, peer_key: '7'.repeat(64) })).not.toBe(
      verificationCode(input),
    )
    expect(
      verificationCode({ ...input, description: { platform: 'darwin', capabilities: ['worker'] } }),
    ).not.toBe(verificationCode(input))
  })
})
