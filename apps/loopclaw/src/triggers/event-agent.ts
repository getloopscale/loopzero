import { leaseFromBoundary } from 'loopzero-host/event-bridge'
import type { AgentBoundary, BoundaryLease } from 'loopzero-host/event-bridge'

import type { TurnAgent } from '../agent-port.js'

/** Runs `work` with one agent of its own request, as `createContainer().withAgent` does. */
export type EventWithAgent = AgentBoundary<TurnAgent>

/** `leaseFromBoundary` bound to LoopClaw's event agent: the lease each event run asks for. */
export const leaseFrom: (withAgent: EventWithAgent) => () => Promise<BoundaryLease<TurnAgent>> = leaseFromBoundary
