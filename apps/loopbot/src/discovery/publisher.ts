import { DiscoveryError, type DiscoveryErrorRoute } from '@getloopscale/loopzero-host/discovery'

import { LoopBotConfigError } from '../control-plane/errors.js'

/**
 * The port between the LAN announcer and the library that speaks DNS-SD (plan D2). This file
 * imports no library and no UDP module: the announcer is tested against a fake that opens no
 * socket, and `lan-publisher.ts` wraps the one adapter, `@getloopscale/loopzero-host/discovery-bonjour`.
 */

/** The one DNS-SD service LoopBot publishes: `_loopbot._tcp` with the bound port. */
export interface PublishedService {
  readonly name: string
  readonly type: 'loopbot'
  readonly port: number
  /** Exactly the control path; no token and no setting value ever reaches the TXT record (NFR-003). */
  readonly txt: { readonly path: '/control' }
}

export interface ServicePublisher {
  publish(service: PublishedService): void
  /** Withdraw every published service (goodbye records); rejects when the goodbye send fails. */
  unpublishAll(): Promise<void>
  /** Close the library's socket. */
  destroy(): Promise<void>
}

export type PublisherFactory = (options: { onError(error: LoopBotDiscoveryError): void }) => ServicePublisher

export type { DiscoveryErrorRoute }

/** A LAN discovery failure. Discovery stops and LoopBot keeps serving on its listener (plan D3). */
export class LoopBotDiscoveryError extends DiscoveryError {
  constructor(cause: unknown, route: DiscoveryErrorRoute) {
    super(cause, route)
    this.name = 'LoopBotDiscoveryError'
  }
}

export type DiscoveryMode = 'on' | 'off'

/**
 * `LOOPBOT_MDNS`, trimmed: unset, empty or `on` announces, `off` does not, anything else stops the
 * start. Case-sensitive, so `ON` is refused like B-372's `YES`. The message never carries the value.
 */
export function parseDiscoveryMode(env: Readonly<Record<string, string | undefined>>): DiscoveryMode {
  const value = (env.LOOPBOT_MDNS ?? '').trim()
  if (value === '' || value === 'on') return 'on'
  if (value === 'off') return 'off'
  throw new LoopBotConfigError('LOOPBOT_MDNS must be on or off', { variable: 'LOOPBOT_MDNS' })
}
