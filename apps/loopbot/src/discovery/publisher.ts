import { DiscoveryError, type DiscoveryErrorRoute, type ServicePublisher } from '@getloopscale/loopzero-host/discovery'

import { LoopBotConfigError } from '../control-plane/errors.js'

/**
 * The port between the LAN announcer and the library that speaks DNS-SD (plan D2). This file
 * imports no library and no UDP module: the announcer is tested against a fake that opens no
 * socket, and `lan-publisher.ts` wraps the one adapter, `@getloopscale/loopzero-host/discovery-bonjour`.
 */

export type { PublishedService, ServicePublisher } from '@getloopscale/loopzero-host/discovery'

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
