/**
 * `loopzero-host/event-bridge`: how an app turns something that is not a chat message (a signed
 * webhook, an inbound e-mail, an MCP server event) into one isolated agent run whose answer is
 * posted to a chat. The runs themselves come from `loopzero-gateway-agent` (`createEventRun`,
 * `createTrigger`, which frame the payload with `frameUntrusted`); this module adds the pieces
 * around them: the agent lease over a request boundary, the `<platform>[@<account>]:<channel>`
 * reply target, the webhook router with a body cap, the e-mail hook and the MCP subscriptions.
 */
export { EventBridgeError } from './errors.js'
export type { EventBridgeErrorCode } from './errors.js'
export { leaseFromBoundary } from './lease.js'
export type { AgentBoundary, BoundaryLease } from './lease.js'
export { parseReplyTarget } from './reply-target.js'
export type { ReplyTarget, ReplyTargetOptions } from './reply-target.js'
export {
  WEBHOOK_MAX_BODY_BYTES,
  createWebhookRouter,
  webhookAccountOf,
  webhookPlatformOf,
} from './webhook-router.js'
export type { WebhookRoute, WebhookRouterOptions } from './webhook-router.js'
export type { CreateEventRun, EventDelivery, EventRunSpec, EventRunner } from './event-run.js'
export { EMAIL_TRIGGER_FRAMING, createEmailTrigger, emailAttributes } from './email-trigger.js'
export type { EmailTrigger, EmailTriggerOptions } from './email-trigger.js'
export { MCP_EVENT_FRAMING, MCP_EVENT_MAX_CHARS, startMcpEventRuns } from './mcp-events.js'
export type { McpEventRuns, McpEventRunsOptions, McpEventServer } from './mcp-events.js'
