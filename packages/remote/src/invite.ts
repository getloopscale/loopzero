import { createHmac, hkdfSync } from 'node:crypto'

import { canonicalJson, fromBase64Url, toBase64Url } from './encoding.js'
import { RemoteProtocolError } from './errors.js'

const SCHEME = 'loopzero-remote:'
const PROOF_SALT = 'loopzero/invite/v1'
const PROOF_INFO = 'proof-key'
const PROOF_DOMAIN = 'loopzero/invite-proof/v1'
const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
/** Member roles are opaque names the app gives meaning to; `node` is reserved for node invites. */
export const ROLE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/
export const NODE_ROLE = 'node'
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, every repetition bounded or over a disjoint class; no backtracking
const ADDRESS = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]):\d{1,5}$/i

/** `a.b.c.d:port` or `[v6]:port`, the direct addresses a link or a notice may name. */
export function isDirectAddress(address: string): boolean {
  return ADDRESS.test(address)
}
const FIELDS = ['v', 'kind', 'role', 'i', 'n', 'k', 'r', 'relay', 'addr'] as const
const REQUIRED = new Set(['v', 'kind', 'role', 'i', 'n', 'k', 'r'])

/** Who an invite admits: a person's device (`member`, with a role) or a headless node. */
export type InviteKind = 'member' | 'node'

/**
 * Everything a joining device needs, in one link: which instance and server key to dial, the root
 * it must pin, the relay to reach it through (or direct addresses), and the invite's single-use
 * secret. The secret lives in the fragment, which no HTTP client sends to a server.
 */
export interface InviteLink {
  readonly kind: InviteKind
  readonly role: string
  readonly instance_id: string
  readonly invite_id: string
  readonly secret: Uint8Array
  readonly server_key: string
  readonly root_fp: string
  readonly relay_url: string | undefined
  readonly addresses: readonly string[]
}

/** The key a redemption proves possession of: HKDF of the link secret. The instance keeps this, never the secret. */
export function deriveProofKey(secret: Uint8Array): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', secret, PROOF_SALT, PROOF_INFO, 32))
}

/** HMAC-SHA-256 under the proof key over the instance, the invite and the redeeming key; lowercase hex. */
export function inviteProof(
  proofKey: Uint8Array,
  parts: { readonly instance_id: string; readonly invite_id: string; readonly peer_key: string },
): string {
  return createHmac('sha256', proofKey)
    .update(`${PROOF_DOMAIN}\0${canonicalJson(parts)}`, 'utf8')
    .digest('hex')
}

function refuse(message: string, field: string): never {
  throw new RemoteProtocolError(`invite link: ${message}`, field)
}

function checkRelay(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return refuse('the relay is not a URL', 'relay')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    refuse('the relay must be an http(s) URL', 'relay')
  if (url.username !== '' || url.password !== '')
    refuse('the relay URL may not carry credentials', 'relay')
  if (url.search !== '' || url.hash !== '')
    refuse('the relay URL may not carry a query or a fragment', 'relay')
  return url.href
}

/** A link as read or given, before its kind is known to be one this protocol has. */
type UncheckedInviteLink = Omit<InviteLink, 'kind'> & { readonly kind: string }

function validate(link: UncheckedInviteLink): InviteLink {
  const { kind } = link
  if (kind !== 'member' && kind !== 'node') return refuse(`unknown kind ${kind}`, 'kind')
  if (
    kind === 'node'
      ? link.role !== NODE_ROLE
      : !ROLE_PATTERN.test(link.role) || link.role === NODE_ROLE
  )
    refuse(`role ${link.role} does not fit a ${kind} invite`, 'role')
  if (!HEX32.test(link.instance_id)) refuse('the instance id must be 32 lowercase hex', 'n')
  if (!HEX32.test(link.invite_id)) refuse('the invite id must be 32 lowercase hex', 'i')
  if (link.secret.length !== 32) refuse('the secret must be 32 bytes', 'i')
  if (!HEX64.test(link.server_key)) refuse('the server key must be 64 lowercase hex', 'k')
  if (!HEX64.test(link.root_fp)) refuse('the root fingerprint must be 64 lowercase hex', 'r')
  const relay_url = link.relay_url === undefined ? undefined : checkRelay(link.relay_url)
  for (const address of link.addresses)
    if (!isDirectAddress(address)) refuse(`malformed address ${address}`, 'addr')
  if (relay_url === undefined && link.addresses.length === 0)
    refuse('it names neither a relay nor an address', 'relay')
  return { ...link, kind, relay_url, addresses: [...link.addresses] }
}

/** The link text for `link`, refused with `RemoteProtocolError` when `parseInviteLink` would refuse it. */
export function buildInviteLink(link: InviteLink): string {
  const checked = validate(link)
  const params: [string, string][] = [
    ['v', '1'],
    ['kind', checked.kind],
    ['role', checked.role],
    ['i', `${checked.invite_id}.${toBase64Url(checked.secret)}`],
    ['n', checked.instance_id],
    ['k', checked.server_key],
    ['r', checked.root_fp],
  ]
  if (checked.relay_url !== undefined) params.push(['relay', checked.relay_url])
  if (checked.addresses.length > 0) params.push(['addr', checked.addresses.join(',')])
  const fields = params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
  return `${SCHEME}//join#${fields.join('&')}`
}

/**
 * A strict decoder: the scheme, `//join`, no query, every field at most once, the required ones
 * present, nothing unknown, and every value well formed. Treat the whole link as a secret.
 */
export function parseInviteLink(text: string): InviteLink {
  const trimmed = text.trim()
  const prefix = `${SCHEME}//join#`
  if (!trimmed.startsWith(prefix)) refuse(`it must start with ${prefix}`, 'scheme')
  const seen = new Map<string, string>()
  for (const pair of trimmed.slice(prefix.length).split('&')) {
    const at = pair.indexOf('=')
    const key = at === -1 ? pair : pair.slice(0, at)
    if (!(FIELDS as readonly string[]).includes(key)) refuse(`unknown field ${key}`, key)
    if (seen.has(key)) refuse(`field ${key} appears twice`, key)
    let value: string
    try {
      value = decodeURIComponent(pair.slice(at + 1))
    } catch {
      return refuse(`field ${key} is not URL-encoded`, key)
    }
    seen.set(key, value)
  }
  for (const key of REQUIRED) if (!seen.has(key)) refuse(`field ${key} is missing`, key)
  if (seen.get('v') !== '1') refuse(`unknown version ${seen.get('v') ?? ''}`, 'v')
  const invite = seen.get('i')!
  const dot = invite.indexOf('.')
  if (dot === -1) refuse('field i must be <invite id>.<secret>', 'i')
  let secret: Uint8Array
  try {
    secret = fromBase64Url(invite.slice(dot + 1), 32, 'secret')
  } catch (error) {
    return refuse((error as Error).message, 'i')
  }
  const addr = seen.get('addr')
  return validate({
    kind: seen.get('kind')!,
    role: seen.get('role')!,
    instance_id: seen.get('n')!,
    invite_id: invite.slice(0, dot),
    secret,
    server_key: seen.get('k')!,
    root_fp: seen.get('r')!,
    relay_url: seen.get('relay'),
    addresses: addr === undefined || addr === '' ? [] : addr.split(','),
  })
}
