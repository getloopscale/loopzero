/**
 * M84 — os símbolos de cliente do agente agora VIVEM em `@getloopscale/loopzero-agents/client`. O que resta aqui é
 * PASS-THROUGH: manter uma segunda implementação do mesmo transporte no mesmo processo é exatamente
 * o que o M79 acabou de eliminar. O re-export existe para que quem já importava `loopzero/client` não
 * quebre.
 */
export { loopZeroFetch, LoopZeroFetchError } from './loopzero-fetch.js'
export type { InferResponse, InferQuery, InferBody, LoopZeroFetchOptions } from './loopzero-fetch.js'

// G1 — typed-client Proxy facade over loopZeroFetch.
export { createAppClient } from './app-client.js'
export type { CreateAppClientOptions } from './app-client.js'

export { createBatcher } from './batch.js'
export type {
  Batcher,
  BatchRequest,
  BatchResponse,
  BatchTransport,
  BatcherOptions,
} from './batch.js'

export { stableQueryKey, buildUseLoopZeroQueryConfig } from './react-query-adapter.js'

// M2 — agents/*.ts convention: typed UIMessageStream hook + pure reader.
// (The pre-M2 proprietary agent client surface — the old stream hook, its SSE
// parser, and the tool-card correlator — was removed in the M3 clean break; the
// canonical agent client is `useAgent` over the ai-sdk UIMessageStream wire.)
export {
  consumeUIMessageStream,
  responseToChunkStream,
  consumeChunkStream,
} from '@getloopscale/loopzero-agents/client'
export { useAgent } from '@getloopscale/loopzero-agents/client/react'
export type { UseAgentReturn, UseAgentOptions, UseAgentStatus } from '@getloopscale/loopzero-agents/client/react'

// M47 (ADR-M47-2) — the typed, client-safe agent handle (`useAgent(chat)` — no magic string, no dup type).
export { agentHandle, isAgentHandle } from '@getloopscale/loopzero-agents/client'
export type { AgentHandle } from '@getloopscale/loopzero-agents/client'

// M41 (ADR-0050) — the unified agent-client transport seam (`ai`'s ChatTransport + optional approve),
// the two shipped transports, and the framework-agnostic store `useAgent` binds over.
export type { AgentTransport, ApprovalDecision, RequestContext } from '@getloopscale/loopzero-agents/client'
export { HttpTransport } from '@getloopscale/loopzero-agents/client'
export type { HttpTransportOptions } from '@getloopscale/loopzero-agents/client'
export { InProcessTransport } from '@getloopscale/loopzero-agents/client'
export type {
  InProcessTransportOptions,
  InProcessRunner,
  InProcessRunInput,
  InProcessApprovalRequestLike,
  InProcessAwaitApproval,
} from '@getloopscale/loopzero-agents/client'
// M42 (ADR-0051) — Tauri desktop push transport over an injected Channel-shaped source.
export { ChannelTransport } from '@getloopscale/loopzero-agents/client'
export type {
  ChannelTransportOptions,
  ChannelPushSource,
  ChannelTurnHandlers,
} from '@getloopscale/loopzero-agents/client'
export { AgentClient } from '@getloopscale/loopzero-agents/client'
export type { AgentClientState } from '@getloopscale/loopzero-agents/client'
// M44 (ADR-0053) — the standalone (no-React) client is also re-exported here for convenience; a node
// consumer should import it from the React-free `loopzero/client/core` entry instead.
export { createAgentClient } from './create-agent-client.js'
export type { AgentClientHandle, CreateAgentClientOptions } from './create-agent-client.js'

// Link with prefetch — instant navigation for multi-page apps
export { Link } from './link.js'
export type { LinkProps, PrefetchBehavior } from './link.js'

// SEO — metadata helper (React 19 native hoisting)
export { Metadata } from './metadata.js'
export type { MetadataProps } from './metadata.js'

// Image — lazy loading + responsive
export { Image } from './image.js'
export type { ImageProps } from './image.js'
export type {
  Fetcher,
  FetchOptionsLike,
  QueryKey,
  UseLoopZeroQueryConfig,
} from './react-query-adapter.js'

// M30 — client host for MCP App ui:// resources (sandboxed iframe + capability-scoped guest API).
export { mountMcpApp, createGuestMessageHandler, MCP_APP_SANDBOX } from './mcp-app-host.js'
export type { GuestMessage, McpAppHostOptions, McpAppHandle } from './mcp-app-host.js'

/**
 * The wire types, re-exported (plan `remover-dependencia-ai`, EC-7).
 *
 * A scaffolded app pins `loopzero`, not `@getloopscale/loopzero-presenter` — so an app that needs to name a
 * message type must reach it through a package it already declares. Pointing app code at
 * `@getloopscale/loopzero-presenter/wire` directly would make the scaffold import something its manifest never
 * mentions, and it would break on the user's first `npm test`.
 */
export type {
  WireChunk as UIMessageChunk,
  WireMessage as UIMessage,
  WireMessagePart as UIMessagePart,
} from '@getloopscale/loopzero-presenter/wire'
