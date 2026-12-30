/**
 * `loopzero-agents/a2a` — call a remote agent over HTTP as a tool.
 *
 * A subpath rather than a member of the root barrel. The root bundle reached 41 992 bytes against
 * its 42 000-byte cap once `createA2ATool` learned to read the served event stream (B-407), and the
 * A2A client is a remote-delegation tool most agents never import. Moving it here means an app that
 * never delegates over the network does not pay for it (bundle decision F-arch-5).
 *
 * The agent card builder is also exported here (and stays in the root barrel); the MCP server
 * manifest stays in the root barrel only.
 */
export { A2ATimeoutError, createA2ATool } from './a2a/a2a-client.js'
export type { A2AAuth, A2AToolConfig } from './a2a/a2a-client.js'
export { A2ACardNotFoundError, A2AUnauthorizedError, findA2AAgent } from './a2a/a2a-remote-agent.js'
export type { A2ARemoteAgent, FindA2AAgentOptions } from './a2a/a2a-remote-agent.js'
export { createA2AJsonRpcHandler } from './a2a/a2a-json-rpc-handler.js'
export type { A2AJsonRpcHandlerOptions } from './a2a/a2a-json-rpc-handler.js'
export { buildAgentCard, agentCardPath, wellKnownCardPath } from './a2a/agent-card.js'
export type {
  A2ACapabilities,
  A2ASkill,
  AgentCard,
  BuildAgentCardOptions,
  PlainAgentCardInput,
} from './a2a/agent-card.js'

// A2A protocol 1.0 server, on the official SDK's request handler.
export { createA2AServer, webhookRefusal } from './a2a/a2a-server.js'
export type { A2APushOptions, A2AServer, A2AServerOptions } from './a2a/a2a-server.js'
export { createA2AWebHandler } from './a2a/a2a-web-handler.js'
export type { A2ARequestScope, A2AWebHandlerOptions } from './a2a/a2a-web-handler.js'
export { createFileA2ATaskStore, createFilePushNotificationStore } from './a2a/a2a-file-stores.js'
export {
  A2A_PENDING_APPROVALS_KEY,
  A2A_TOOL_DECISIONS_KEY,
  createTurnStreamExecutor,
} from './a2a/a2a-turn-executor.js'
export type { A2APendingApproval, A2AToolDecision, A2ATurnSource } from './a2a/a2a-turn-executor.js'
export { a2aCardJson, a2aCardResponse, buildA2ACard } from './a2a/a2a-card.js'
export type {
  A2ACardResponseOptions,
  A2ACardSecurity,
  A2ACardSkill,
  BuildA2ACardOptions,
} from './a2a/a2a-card.js'
// Card signing (spec section 8.4) is the SDK's own: JWS over the JCS form of the card.
export { generateAgentCardSignature, verifyAgentCardSignature } from '@a2a-js/sdk'
export type { AgentCardSignatureGenerator } from '@a2a-js/sdk'
export type {
  PushNotificationStore,
  ServerCallContext,
  TaskStore,
  User as A2AUser,
} from '@a2a-js/sdk/server'
