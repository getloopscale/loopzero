/** Sub-path entry: loopzero-remote/iroh — the tunnel transport over iroh (`@number0/iroh`, an optional peer). */
import { RemoteRelayRequiredError } from '../errors.js'
import type { RemoteTransportFactory } from '../transport.js'

import { bindIrohTransport, type IrohRelayChoice } from './endpoint.js'

/**
 * Where the tunnel's relay is. There is no default: an app names its own relay (the production
 * path: a self-hosted `iroh-relay`, see `loopzero-remote relay`) or opts in to n0's public relays.
 */
export type RemoteRelay =
  | 'n0-public'
  | { readonly url: string; readonly allowInsecureHttp?: boolean }

/** Printed when an app opts in to n0's public relays. */
export const N0_PUBLIC_RELAY_WARNING =
  "remote access uses n0's public iroh relays: a third party's servers, rate-limited, with no SLA, meant for development. They carry only encrypted traffic, but see which keys talk and when. Run your own relay for production (loopzero-remote relay fetch)."

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Check a relay choice; `undefined` is refused naming both choices, and a URL must be https unless explicitly allowed. */
export function resolveRelay(relay: RemoteRelay | undefined): IrohRelayChoice {
  if (relay === undefined)
    throw new RemoteRelayRequiredError(
      "remote access needs a relay: set a relay URL (your own iroh-relay, the production path) or choose 'n0-public' to use n0's public development relays",
    )
  if (relay === 'n0-public') return { kind: 'n0-public' }
  let url: URL
  try {
    url = new URL(relay.url)
  } catch {
    throw new RemoteRelayRequiredError(`the relay URL is not a URL: ${relay.url}`)
  }
  const httpAllowed = relay.allowInsecureHttp === true || LOOPBACK.has(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && httpAllowed))
    throw new RemoteRelayRequiredError(
      `the relay URL must be https (http only on loopback or when explicitly allowed): ${relay.url}`,
    )
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    throw new RemoteRelayRequiredError(
      `the relay URL may not carry credentials, a query or a fragment: ${relay.url}`,
    )
  return { kind: 'url', url: url.href }
}

export interface IrohTransportOptions {
  readonly relay: RemoteRelay | undefined
  /** `server` for the instance, `client` for a joining or connecting device. */
  readonly role: 'server' | 'client'
  readonly bindAddress?: string
  readonly log?: (line: string) => void
}

/** A {@link RemoteTransportFactory} over iroh. Checks the relay choice at once, before any key exists. */
export function createIrohTransportFactory(options: IrohTransportOptions): RemoteTransportFactory {
  const relay = resolveRelay(options.relay)
  return (seed) =>
    bindIrohTransport(seed, {
      relay,
      role: options.role,
      ...(options.bindAddress === undefined ? {} : { bindAddress: options.bindAddress }),
      ...(options.log === undefined ? {} : { log: options.log }),
    })
}
