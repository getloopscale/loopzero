import { type AgentOptions, effectiveToolNames, type UnresolvedToolSource } from 'loopzero-sdk'

/** One tool a session offers its model, as an export shows it. */
export interface ConversationTool {
  readonly name: string
  /** Absent for a built-in tool, whose description the SDK writes. */
  readonly description?: string
  /** The JSON Schema of the tool's input, as the model is sent it. */
  readonly parameters?: Record<string, unknown>
}

/**
 * What a session's agent was opened with besides its history: the system prompt and the tools.
 * An export carries it so a reader sees what the model was told and could call, as OpenClaw's
 * `/export` and trajectory bundles do.
 */
export interface ConversationContext {
  /** Absent when the agent was opened with none (or an empty one), or with a resolver the options cannot show. */
  readonly systemPrompt?: string
  /** The declared tools first, then the built-in ones the options leave on. */
  readonly tools: readonly ConversationTool[]
  /**
   * Tool sources that are configured but are listed only once the agent runs (MCP servers,
   * plugins, the reasoning tool), so `tools` is not the whole catalog when this is not empty.
   */
  readonly unlistedToolSources?: readonly UnresolvedToolSource[]
}

/**
 * The context of an agent opened with `options`: its system prompt when it is a string, every
 * declared tool with its description and input schema, and the built-in tools still on by name
 * (`effectiveToolNames`). Pure: nothing is opened or called.
 */
export function conversationContextOf(options: AgentOptions): ConversationContext {
  const declared: ConversationTool[] = (options.tools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }))
  const catalog = effectiveToolNames(options)
  const declaredNames = new Set(declared.map((tool) => tool.name))
  const builtIn = catalog.names
    .filter((name) => !declaredNames.has(name))
    .map((name): ConversationTool => ({ name }))
  const systemPrompt =
    typeof options.systemPrompt === 'string' && options.systemPrompt !== ''
      ? options.systemPrompt
      : undefined
  return {
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    tools: [...declared, ...builtIn],
    ...(catalog.unresolved.length === 0 ? {} : { unlistedToolSources: catalog.unresolved }),
  }
}
