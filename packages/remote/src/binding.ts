import { domainBytes, fromBase64Url, fromHex, toBase64Url, toHex } from './encoding.js'
import { RemoteBindingError } from './errors.js'
import { type Ed25519Key, fingerprint, verifyEd25519 } from './keys.js'

const DOMAIN = 'loopzero/remote-binding/v1'
const KIND = 'loopzero-remote/server-binding'
const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
/** A binding body has exactly these fields. */
const BINDING_KEYS = [
  'binding_seq',
  'instance_id',
  'issued_at',
  'kind',
  'root_key',
  'server_key',
  'version',
]

/**
 * Which tunnel key an instance answers on, signed by the owner root. A client pins the root's
 * fingerprint and the instance id when it enrolls and dials only a server key a binding it verified
 * names; a move to new keys is a new binding with a higher sequence.
 */
export interface ServerBindingBody {
  readonly kind: typeof KIND
  readonly version: 1
  readonly instance_id: string
  readonly server_key: string
  readonly root_key: string
  readonly binding_seq: number
  /** Unix seconds. */
  readonly issued_at: number
}

export interface ServerBinding {
  readonly body: ServerBindingBody
  /** Base64url Ed25519 signature by `body.root_key`. */
  readonly signature: string
}

/** What a client holds after enrolling: the root it trusts and the instance it joined. */
export interface BindingPin {
  readonly root_fp: string
  readonly instance_id: string
}

export function signServerBinding(
  fields: Pick<ServerBindingBody, 'instance_id' | 'server_key' | 'binding_seq' | 'issued_at'>,
  root: Ed25519Key,
): ServerBinding {
  const body: ServerBindingBody = {
    kind: KIND,
    version: 1,
    ...fields,
    root_key: toHex(root.publicKey),
  }
  return { body, signature: toBase64Url(root.sign(domainBytes(DOMAIN, body))) }
}

function shapeOf(binding: unknown): ServerBinding {
  const refuse = (what: string): never => {
    throw new RemoteBindingError(`not a server binding: ${what}`, 'bad_shape')
  }
  if (typeof binding !== 'object' || binding === null) return refuse('not an object')
  const { body, signature } = binding as { body?: unknown; signature?: unknown }
  if (typeof signature !== 'string') return refuse('no signature')
  if (typeof body !== 'object' || body === null) return refuse('no body')
  const b = body as Record<string, unknown>
  const keys = Object.keys(b)
  if (keys.length !== BINDING_KEYS.length || !BINDING_KEYS.every((key) => Object.hasOwn(b, key)))
    return refuse(`fields ${keys.join(',')}`)
  if (b.kind !== KIND || b.version !== 1) return refuse('kind or version')
  if (typeof b.instance_id !== 'string' || !HEX32.test(b.instance_id)) return refuse('instance_id')
  if (typeof b.server_key !== 'string' || !HEX64.test(b.server_key)) return refuse('server_key')
  if (typeof b.root_key !== 'string' || !HEX64.test(b.root_key)) return refuse('root_key')
  if (!Number.isSafeInteger(b.binding_seq) || (b.binding_seq as number) < 1)
    return refuse('binding_seq')
  if (!Number.isSafeInteger(b.issued_at) || (b.issued_at as number) < 0) return refuse('issued_at')
  return { body: b as unknown as ServerBindingBody, signature }
}

/**
 * The body of `binding` once it verifies against `pin`: signed by the pinned root, for the pinned
 * instance, at or above `minSeq`, and naming `serverKey` when the caller dialed one. Every refusal
 * is a `RemoteBindingError` whose `reason` says which check failed.
 */
export function verifyServerBinding(
  binding: unknown,
  pin: BindingPin,
  options: { readonly minSeq?: number; readonly serverKey?: string } = {},
): ServerBindingBody {
  const { body, signature } = shapeOf(binding)
  const rootKey = fromHex(body.root_key, 32, 'root_key')
  if (fingerprint(rootKey) !== pin.root_fp)
    throw new RemoteBindingError(
      'the binding is signed by a root this client does not trust',
      'root_mismatch',
    )
  let signatureBytes: Uint8Array
  try {
    signatureBytes = fromBase64Url(signature, 64, 'signature')
  } catch {
    throw new RemoteBindingError('the binding signature is malformed', 'bad_signature')
  }
  if (!verifyEd25519(rootKey, domainBytes(DOMAIN, body), signatureBytes))
    throw new RemoteBindingError('the binding signature does not verify', 'bad_signature')
  if (body.instance_id !== pin.instance_id)
    throw new RemoteBindingError(
      `the binding is for instance ${body.instance_id}, not ${pin.instance_id}`,
      'instance_mismatch',
    )
  if (options.minSeq !== undefined && body.binding_seq < options.minSeq)
    throw new RemoteBindingError(
      `the binding sequence ${body.binding_seq} is older than the known ${options.minSeq}`,
      'stale_binding',
    )
  if (options.serverKey !== undefined && body.server_key !== options.serverKey)
    throw new RemoteBindingError(
      'the binding names another server key than the one dialed',
      'server_key_mismatch',
    )
  return body
}
