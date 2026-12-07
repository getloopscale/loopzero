import type { BasePlatformAdapter, PlatformName } from 'loopzero-gateway'
import { createEventRun } from 'loopzero-gateway-agent'
import { startMcpEventRuns } from 'loopzero-host/event-bridge'
import type { McpEventRuns, McpEventRunsOptions } from 'loopzero-host/event-bridge'

import { leaseFrom } from './event-agent.js'
import type { EventWithAgent } from './event-agent.js'
import type { McpEventsSettings } from './mcp-events-settings.js'

export type McpEvents = McpEventRuns

export interface McpEventsOptions {
  readonly settings: McpEventsSettings
  /** The started adapter of a platform's account (absent: the default one). */
  readonly adapterFor: (platform: PlatformName, account?: string) => BasePlatformAdapter | undefined
  /** One request boundary per event, on a tool-less agent disposed when the run ends. */
  readonly withAgent: EventWithAgent
  readonly write: (line: string) => void
  readonly secrets?: readonly string[]
  /** Tests inject a subscriber factory; the process uses the SDK's. */
  readonly createSubscriber?: McpEventRunsOptions<unknown>['createSubscriber']
}

/**
 * The MCP events of `LOOPCLAW_MCP_EVENTS_*`: each authenticated delivery posts "event received" to
 * the owner's chat, runs once on a tool-less agent and posts the outcome there.
 */
export async function startMcpEvents(options: McpEventsOptions): Promise<McpEvents> {
  const { settings, adapterFor } = options
  const { platform, account, channelId } = settings.replyTo
  return startMcpEventRuns({
    createRun: createEventRun,
    servers: settings.servers,
    agent: leaseFrom(options.withAgent),
    deliverTo: () => ({ adapter: adapterFor(platform, account), channelId }),
    ...(settings.callbackOrigin === undefined ? {} : { callbackOrigin: settings.callbackOrigin }),
    ...(settings.host === undefined ? {} : { host: settings.host }),
    ...(settings.port === undefined ? {} : { port: settings.port }),
    ...(settings.events === undefined ? {} : { events: settings.events }),
    ...(settings.arguments === undefined ? {} : { arguments: settings.arguments }),
    ...(settings.instructions === undefined ? {} : { instructions: settings.instructions }),
    secrets: options.secrets ?? [],
    write: options.write,
    ...(options.createSubscriber === undefined ? {} : { createSubscriber: options.createSubscriber }),
  })
}
