import { createBonjourPublisher as createHostBonjourPublisher } from 'loopzero-host/discovery-bonjour'

import { type ServicePublisher, LoopClawDiscoveryError } from './publisher.js'

export interface BonjourPublisherOptions {
  onError(error: LoopClawDiscoveryError): void
  /** The interface the multicast socket binds; only the adapter's own tests set it. */
  readonly interface?: string
  /** The address packets are sent to; only the adapter's own tests set it. */
  readonly ip?: string
}

/** The shared `loopzero-host` adapter, with its errors reported as `LoopClawDiscoveryError`. */
export function createBonjourPublisher(options: BonjourPublisherOptions): ServicePublisher {
  const { onError, ...rest } = options
  return createHostBonjourPublisher({
    ...rest,
    onError: (error) => onError(new LoopClawDiscoveryError(error.cause, error.route)),
  })
}
