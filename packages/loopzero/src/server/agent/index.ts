/**
 * `loopzero/server/agent` — the agent-seam sub-path (T2.5).
 *
 * The public agent-domain surface, addressable directly instead of through the deprecated umbrella
 * `loopzero/server`. It gathers: the in-process turn seam (M35 — an Ink TUI / Tauri drives one agent turn in
 * ONE process, no HTTP loopback), the agent-tool adapters (workflow / ACP / vendor), the code-mode sandbox,
 * channel webhooks, and MCP stdio / app-resources. The umbrella re-exports this barrel for back-compat until
 * `0.x+2`; new code should import from `loopzero/server/agent`.
 */

// Agent-tool adapters — wrap an external runtime (coding agent, SDK workflow) as a `CustomTool`.
export { createWorkflowTool } from './workflow-tool.js'
export type { WorkflowLike, WorkflowToolConfig, WorkflowToolRun } from './workflow-tool.js'
export {
  createACPTool,
  NodeAcpTransport,
  AcpTransportClosedError,
  AcpRequestTimeoutError,
  AcpTurnStoppedError,
  DEFAULT_ACP_TIMEOUT_MS,
} from './acp-tool.js'
export type { AcpTool, AcpToolConfig, AcpToolTransport } from './acp-tool.js'
export { resolveAgentCommand } from './resolve-agent-command.js'
export { acpAgentEnv } from './acp-agent-env.js'
export { createVendorAgentTool } from './vendor-agent-tool.js'
export type { VendorAgentClient, VendorAgentToolConfig } from './vendor-agent-tool.js'

// Code-mode sandbox — agent composes tools in code run inside an INJECTED isolation boundary.
export { createCodeMode, CodeModePermissionDeniedError } from './code-mode.js'
export type { Sandbox, CodeModeApi, CodeModeConfig, CodeModePermission } from './code-mode.js'

// Channel webhook routes (Slack / Telegram / Discord) with per-platform signature validation.
export { handleChannelWebhook, parseChannelPath, isChannelPath } from './channel-webhook.js'
export type { ChannelEnqueue, ChannelMessage, ChannelWebhookConfig } from './channel-webhook.js'

// In-process agent-turn seam (M35, Model A): drive an agent turn in one process with inline HITL.
// M84 — the transport LIVES in `loopzero-agents`. A pass-through, not a copy (ADR-2).
export { streamAgentTurnInProcess, InProcessApprovalRequiredError } from 'loopzero-agents'
export type {
  StreamAgentTurnInProcessInput,
  StreamAgentTurnDeps,
  InProcessApprovalRequest,
  InProcessAwaitApproval,
  // loopzero#663 — the parameter type crosses with the function. Exporting `streamAgentTurnInProcess`
  // while withholding the type it now accepts would leave a consumer unable to NAME what it must
  // pass, which is how the `unknown` got there in the first place.
  AgentModule,
} from 'loopzero-agents'

// MCP stdio transport + `ui://` app resources served by the MCP server.
export {
  serveMcpStdio,
  serveMcpToolsStdio,
  handleMcpStdioLine,
  type StdioStreams,
} from './mcp-stdio.js'
export { handleMcpToolsJsonRpc, handleMcpToolsHttp } from './mcp-handler.js'
export type { McpHttpOptions, McpToolsOptions } from './mcp-handler.js'
export {
  defineAppResource,
  buildResourceDescriptors,
  readAppResource,
  extractAppResources,
} from './mcp-app-resources.js'
export type {
  AppResource,
  AppResourceInput,
  McpResourceDescriptor,
  McpResourceContents,
} from './mcp-app-resources.js'
export type { McpServerCardDeclaration } from './mcp-server-card.js'
export type { McpSkillsDeclaration } from './mcp-skills.js'
export { askMcpClient, canAskMcpClient, McpClientInputUnavailableError } from './mcp-tasks.js'
export type {
  McpClientAnswer,
  McpClientQuestion,
  McpTaskMode,
  McpTasksOptions,
} from './mcp-tasks.js'
export { createInMemoryMcpTaskStore, setMcpTaskStore } from './mcp-task-store.js'
export type { McpTaskChange, McpTaskStatus, McpTaskStore, StoredMcpTask } from './mcp-task-store.js'
export { createPostgresMcpTaskStore } from './mcp-task-store-postgres.js'
export type { PostgresMcpTaskStoreOptions } from './mcp-task-store-postgres.js'

// Feedback on an agent's runs, from people and from scorers: `export const feedback = {}`.
export type { AgentFeedback, RunScorer, ScoredRun } from './feedback.js'
export { createInMemoryFeedbackStore, setFeedbackStore } from './feedback-store.js'
export type { Feedback, FeedbackChange, FeedbackQuery, FeedbackStore } from './feedback-store.js'
export { createPostgresFeedbackStore } from './feedback-store-postgres.js'
export type { PostgresFeedbackStoreOptions } from './feedback-store-postgres.js'
export { createInMemoryTraceStore, getTraceStore, setTraceStore } from './trace-store.js'
export type {
  InMemoryTraceStoreOptions,
  StoredRunRecord,
  StoredSpan,
  StoredTrace,
  TraceQuery,
  TraceRetention,
  TraceStore,
  TraceSummary,
} from './trace-store.js'
export { createSqliteTraceStore } from './trace-store-sqlite.js'
export type { SqliteTraceStoreOptions } from './trace-store-sqlite.js'
export { createPostgresTraceStore } from './trace-store-postgres.js'
export type { PostgresTraceStoreOptions } from './trace-store-postgres.js'

/**
 * M79 — the provider resolver becomes REACHABLE.
 *
 * It was complete and marked `@public` in its own JSDoc, and exported by nothing: the note in
 * `../index.ts` listed it among the "internal survivors". A second resolver nobody can reach is
 * what guarantees a consumer writes the third — which is exactly what happened.
 *
 * Deleting it instead was the other option the milestone offered, and it was measured and rejected:
 * the SDK does not own provider base URLs, so the three vendor endpoints would have had to move into
 * every app's config, breaking zero-config `loopzero dev`.
 */
export {
  listProviders,
  registerProvider,
  resetProviderRegistry,
  resolveProvider,
  tryResolveProvider,
} from './provider-resolver.js'
export type { ProviderDescriptor, ResolvedProvider } from './provider-resolver.js'

// Durable HITL approvals (#1960): keep pending approvals in a store so a restart or another
// instance can list and resume them. Opt in with `configureApprovalRegistry(createDurableApprovalRegistry(store))`.
export { createFileApprovalStore, createDurableApprovalRegistry } from './approval-store.js'
// Pending approvals in Postgres, settled by code (a chat button) or by an expiry sweep (#38).
export {
  createPostgresApprovalStore,
  type PostgresApprovalStore,
  type PostgresApprovalStoreOptions,
} from './approval-store-postgres.js'
export {
  decisionOnTimeout,
  settleApproval,
  settleExpiredApprovals,
  type ResumeDeferredCall,
  type SettleOutcome,
  type ToolDecision,
} from './approval-settle.js'
export type { ApprovalStore, StoredApproval } from './approval-store.js'
export { configureApprovalRegistry } from './approval-registry.js'

// A2A protocol 1.0: each agent is served at `POST /api/agents/<name>/a2a` unless it exports
// `a2a = false`. Tasks live in memory until the app keeps them somewhere durable.
export { configureA2A, type A2AConfig } from './a2a-route.js'

// Resumable streams across instances: a run streamed by one instance resumes on another from
// `Last-Event-ID`, and a thread subscriber finds the run another instance streams.
export {
  createInMemoryRunEventStore,
  setRunEventStore,
  type RunEventStore,
  type StoredFrame,
  type StoredRun,
} from './run-event-store.js'
export {
  createInMemoryThreadRunStore,
  setThreadRunStore,
  type ThreadRunStore,
} from './thread-run-store.js'
export {
  createPostgresRunEventStore,
  createPostgresThreadRunStore,
  type PostgresRunEventStoreOptions,
  type PostgresThreadRunStoreOptions,
} from './run-event-store-postgres.js'

// Run a served agent with no request attached: a schedule, a queue job, another agent.
export { answerAgentApproval, type AgentApprovalAnswer } from './answer-agent-approval.js'
export { runAgentTurn, type AgentTurnInput, type AgentTurnResult } from './run-agent-turn.js'
