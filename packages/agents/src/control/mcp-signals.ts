/**
 * What an MCP server announces, as signals. A notification or an event comes from a remote server,
 * so its data reaches the model framed as untrusted.
 */
import { describeMcpNotification, type McpServerNotification } from 'loopzero-sdk/mcp'

import { frameUntrustedText } from '../knowledge/untrusted-frame.js'

import type { Signal } from './signals.js'

/** The default for the longest slice of an event's JSON put in a notification. */
const MAX_EVENT_CHARS = 8000

/** The resource `uri` of the MCP server `server`, or without a `uri` the server's own lists. */
export function mcpResource(server: string, uri?: string): string {
  return uri === undefined ? `mcp:${server}` : `mcp:${server}:${uri}`
}

/** The events called `event` of the MCP server `server`. */
export function mcpEventResource(server: string, event: string): string {
  return `mcp-event:${server}:${event}`
}

/**
 * A server notification as a signal, for the listener of `watchNotifications`; `undefined` for logs,
 * progress and cancellations, which are about a request and not about a resource.
 */
export function mcpNotificationSignal(notification: McpServerNotification): Signal | undefined {
  const { kind, serverName } = notification
  const changed =
    kind === 'resource_updated' ||
    kind === 'resource_list_changed' ||
    kind === 'tool_list_changed' ||
    kind === 'prompt_list_changed'
  if (!changed) return undefined
  return {
    resource: mcpResource(serverName, kind === 'resource_updated' ? notification.uri : undefined),
    kind: 'mcp',
    body: frameUntrustedText('mcp-notification', describeMcpNotification(notification)),
  }
}

/** An event as `McpEventSubscriber.watch` of `loopzero-sdk/mcp-events` gives it. */
export interface McpSignalEvent {
  readonly eventId: string
  readonly name: string
  readonly timestamp: string
  readonly data: Readonly<Record<string, unknown>>
}

/** An event of the MCP server `server` as a signal, for the `onEvent` of `watch`. */
export function mcpEventSignal(server: string, event: McpSignalEvent): Signal {
  const { eventId, name, timestamp, data } = event
  return {
    resource: mcpEventResource(server, name),
    kind: 'mcp-event',
    idempotencyKey: `${mcpEventResource(server, name)}:${eventId}`,
    body: frameUntrustedText('mcp-event', JSON.stringify(data).slice(0, MAX_EVENT_CHARS), {
      server,
      event: name,
      at: timestamp,
    }),
  }
}
