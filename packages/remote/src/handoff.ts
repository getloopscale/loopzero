import { domainBytes, fromBase64Url, fromHex, toBase64Url, toHex } from './encoding.js'
import { RemoteBindingError } from './errors.js'
import { type Ed25519Key, verifyEd25519 } from './keys.js'

const DOMAIN = 'loopzero/remote-handoff/v1'
const KIND = 'loopzero-remote/handoff'
const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
const HANDOFF_KEYS = ['binding_seq', 'from_key', 'instance_id', 'kind', 'to_key', 'version']

/**
 * The previous tunnel key vouching for its successor: after a move to new keys, the key a device
 * already trusts signs which key now answers. A device takes a pushed notice only when the root
 * signed the new binding and this handoff, signed by the key it dialed, names the same new key.
 */
export interface HandoffBody {
  readonly kind: typeof KIND
  readonly version: 1
  readonly instance_id: string
  /** The tunnel key that signs: the one the device holds. */
  readonly from_key: string
  /** The tunnel key the root's new binding names. */
  readonly to_key: string
  /** The sequence of that new binding. */
  readonly binding_seq: number
}

export interface Handoff {
  readonly body: HandoffBody
  /** Base64url Ed25519 signature by `body.from_key`. */
  readonly signature: string
}

/** What a device expects of a handoff: the key it dialed, and the binding it is about to accept. */
export interface HandoffExpectation {
  readonly instance_id: string
  readonly from_key: string
  readonly to_key: string
  readonly binding_seq: number
}

export function signHandoff(
  fields: Pick<HandoffBody, 'instance_id' | 'to_key' | 'binding_seq'>,
  from: Ed25519Key,
): Handoff {
  const body: HandoffBody = {
    kind: KIND,
    version: 1,
    ...fields,
    from_key: toHex(from.publicKey),
  }
  return { body, signature: toBase64Url(from.sign(domainBytes(DOMAIN, body))) }
}

function refuse(what: string): never {
  throw new RemoteBindingError(`the handoff is refused: ${what}`, 'bad_handoff')
}

function shapeOf(handoff: unknown): Handoff {
  if (typeof handoff !== 'object' || handoff === null) return refuse('not an object')
  const { body, signature } = handoff as { body?: unknown; signature?: unknown }
  if (typeof signature !== 'string') return refuse('no signature')
  if (typeof body !== 'object' || body === null) return refuse('no body')
  const b = body as Record<string, unknown>
  const keys = Object.keys(b)
  if (keys.length !== HANDOFF_KEYS.length || !HANDOFF_KEYS.every((key) => Object.hasOwn(b, key)))
    return refuse(`fields ${keys.join(',')}`)
  if (b.kind !== KIND || b.version !== 1) return refuse('kind or version')
  if (typeof b.instance_id !== 'string' || !HEX32.test(b.instance_id)) return refuse('instance_id')
  if (typeof b.from_key !== 'string' || !HEX64.test(b.from_key)) return refuse('from_key')
  if (typeof b.to_key !== 'string' || !HEX64.test(b.to_key)) return refuse('to_key')
  if (!Number.isSafeInteger(b.binding_seq) || (b.binding_seq as number) < 2)
    return refuse('binding_seq')
  return { body: b as unknown as HandoffBody, signature }
}

/**
 * The body of `handoff` once it is signed by `expected.from_key` and names exactly the instance, the
 * new key and the sequence expected. Any other handoff is a `RemoteBindingError` with reason
 * `bad_handoff`, so a notice pushed by anyone but the key the device trusted is never applied.
 */
export function verifyHandoff(handoff: unknown, expected: HandoffExpectation): HandoffBody {
  const { body, signature } = shapeOf(handoff)
  if (body.from_key !== expected.from_key)
    refuse('it is signed by another key than the one this device trusted')
  let signatureBytes: Uint8Array
  try {
    signatureBytes = fromBase64Url(signature, 64, 'signature')
  } catch {
    return refuse('the signature is malformed')
  }
  if (
    !verifyEd25519(
      fromHex(body.from_key, 32, 'from_key'),
      domainBytes(DOMAIN, body),
      signatureBytes,
    )
  )
    refuse('the signature does not verify')
  if (body.instance_id !== expected.instance_id) refuse('it is for another instance')
  if (body.to_key !== expected.to_key || body.binding_seq !== expected.binding_seq)
    refuse('it names another key or sequence than the signed binding')
  return body
}
