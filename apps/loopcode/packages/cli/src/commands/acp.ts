import { type AgentOrFactory, serveAcp } from 'loopzero-acp'

import { AGENT } from 'loopcode-shared/agent'

/**
 * `loopcode acp` — the ACP agent an editor starts as a subprocess (getloopscale/loopzero#2).
 *
 * The factory is the one `chat-acp.ts` builds for the headless surface. Importing it runs the
 * shared startup steps (`bootstrapSurface`) for the directory the editor chose, so this runs after
 * `-C/--cd` and nothing else may write to stdout: it carries the JSON-RPC frames, and diagnostics go
 * to stderr. The default permission mode, `ask`, sends every tool call to the editor for a decision.
 */
export async function acpCommand(): Promise<void> {
  const { default: factory } = await import('loopcode-agent/chat-acp')
  // `toAgentFactory` declares the handle `loopzero-agents` reads, whose turn handle leaves out
  // `status`; the object it returns is the SDK's own agent, whose runs carry it. The cast states
  // that, where `npx loopzero-acp --entry` used to pass the same export untyped.
  const agent = factory as unknown as AgentOrFactory
  await serveAcp({ agent, info: { name: AGENT.name, version: AGENT.version } })
}
