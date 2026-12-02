import type { ServerBinding } from './binding.js'
import { fromBase64Url, toBase64Url } from './encoding.js'
import { RemoteProtocolError } from './errors.js'
import { isDirectAddress } from './invite.js'

const PREFIX = 'loopzero-remote://retarget#'

/**
 * What the owner hands enrolled devices after a move to new keys: the binding the root signed and
 * where the new key answers. It carries no secret; a device accepts it only if the binding verifies
 * under the root it pinned, with a higher sequence than the one it holds.
 */
export interface RetargetNotice {
  readonly binding: unknown
  readonly relay_url: string | undefined
  readonly addresses: readonly string[]
}

export function buildRetargetNotice(notice: {
  readonly binding: ServerBinding
  readonly relay_url: string | undefined
  readonly addresses: readonly string[]
}): string {
  const params = [`b=${toBase64Url(Buffer.from(JSON.stringify(notice.binding), 'utf8'))}`]
  if (notice.relay_url !== undefined) params.push(`relay=${encodeURIComponent(notice.relay_url)}`)
  if (notice.addresses.length > 0)
    params.push(`addr=${encodeURIComponent(notice.addresses.join(','))}`)
  return `${PREFIX}${params.join('&')}`
}

/** Decodes a notice; the binding inside is not trusted until `verifyServerBinding` accepts it. */
export function parseRetargetNotice(text: string): RetargetNotice {
  const trimmed = text.trim()
  if (!trimmed.startsWith(PREFIX))
    throw new RemoteProtocolError(`a retarget notice starts with ${PREFIX}`, 'scheme')
  const fields = new Map<string, string>()
  for (const pair of trimmed.slice(PREFIX.length).split('&')) {
    const at = pair.indexOf('=')
    const key = at === -1 ? pair : pair.slice(0, at)
    if (!['b', 'relay', 'addr'].includes(key) || fields.has(key))
      throw new RemoteProtocolError(`retarget notice: unexpected field ${key}`, key)
    fields.set(key, decodeURIComponent(pair.slice(at + 1)))
  }
  const encoded = fields.get('b')
  if (encoded === undefined)
    throw new RemoteProtocolError('retarget notice: the binding is missing', 'b')
  let binding: unknown
  try {
    binding = JSON.parse(Buffer.from(fromBase64Url(encoded, undefined, 'b')).toString('utf8'))
  } catch (error) {
    if (error instanceof RemoteProtocolError) throw error
    throw new RemoteProtocolError('retarget notice: the binding is not JSON', 'b')
  }
  const addr = fields.get('addr')
  const addresses = addr === undefined || addr === '' ? [] : addr.split(',')
  for (const address of addresses)
    if (!isDirectAddress(address))
      throw new RemoteProtocolError(`retarget notice: malformed address ${address}`, 'addr')
  const relay = fields.get('relay')
  if (relay === undefined && addresses.length === 0)
    throw new RemoteProtocolError(
      'retarget notice: it names neither a relay nor an address',
      'relay',
    )
  return { binding, relay_url: relay, addresses }
}
