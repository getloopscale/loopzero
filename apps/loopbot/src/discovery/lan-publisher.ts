import { createBonjourPublisher as createHostBonjourPublisher } from '@getloopscale/loopzero-host/discovery-bonjour'

import { type ServicePublisher, LoopBotDiscoveryError } from './publisher.js'

export interface BonjourPublisherOptions {
  onError(error: LoopBotDiscoveryError): void
  /** The interface the multicast socket binds; only the adapter's own tests set it. */
  readonly interface?: string
  /** The address packets are sent to; only the adapter's own tests set it. */
  readonly ip?: string
}

/** The shared `@getloopscale/loopzero-host` adapter, with its errors reported as `LoopBotDiscoveryError`. */
export function createBonjourPublisher(options: BonjourPublisherOptions): ServicePublisher {
  const { onError, ...rest } = options
  return createHostBonjourPublisher({
    ...rest,
    onError: (error) => onError(new LoopBotDiscoveryError(error.cause, error.route)),
  })
}
