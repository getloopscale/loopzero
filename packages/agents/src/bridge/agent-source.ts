/**
 * An agent that is looked up when a run starts, instead of being fixed when its module loads. A file in
 * `agents/` exports one to serve a definition that changes while the server is up.
 */
import type { AgentDefinition } from './define-agent.js'

const AGENT_SOURCE = Symbol.for('loopzero.agent-source')

/** The run a definition is looked up for. Both are absent where there is no conversation, as in an agent card. */
export interface AgentSourceRun {
  readonly sessionId?: string
  /** The caller, as the app's `server/context.ts` identified them. `null` for an anonymous one. */
  readonly subject?: () => Promise<{ readonly id: string } | null>
}

/** The value {@link defineAgentSource} returns. */
export interface AgentSource {
  readonly [AGENT_SOURCE]: true
  readonly definitionFor: (run: AgentSourceRun) => Promise<AgentDefinition>
}

/** Serve whatever `definitionFor` returns: it is called once per run, before the model is. */
export function defineAgentSource(definitionFor: AgentSource['definitionFor']): AgentSource {
  return { [AGENT_SOURCE]: true, definitionFor }
}

function isAgentSource(value: unknown): value is AgentSource {
  return typeof value === 'object' && value !== null && AGENT_SOURCE in value
}

/**
 * The loaded module with its {@link AgentSource}, when it exports one, replaced by the definition for
 * this run. Any other module comes back as it is.
 */
export async function resolveAgentModule(mod: unknown, run: AgentSourceRun = {}): Promise<unknown> {
  if (isAgentSource(mod)) return await mod.definitionFor(run)
  if (typeof mod !== 'object' || mod === null || !('default' in mod)) return mod
  return isAgentSource(mod.default)
    ? { ...mod, default: await mod.default.definitionFor(run) }
    : mod
}
