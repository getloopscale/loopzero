/**
 * M16 (loopzero-ai-first) — serve an agent as an MCP server over HTTP at `/api/agents/<name>/mcp`.
 *
 * Answers `tools/list`, `tools/call` and, for `ui://` App resources (M30), `resources/list` and
 * `resources/read`, to clients of the 2025 revisions (which open with `initialize`) and of
 * 2026-07-28 (which do not). Unknown methods return `-32601`. Web Standards Response (G8).
 */
import { type CompiledTool, compileLoadedAgentModule, resolveAgentModule } from 'loopzero-agents'
import type {
  CustomTool,
  Plugin,
  PreToolCallContext,
  runPreToolCall as RunPreToolCall,
} from 'loopzero-sdk'

import { version as LOOPZERO_VERSION } from '../../../package.json'

import { type AppResource, buildResourceDescriptors, readAppResource } from './mcp-app-resources.js'
import {
  answerModernRequest,
  isModernRequest,
  McpMethodError,
  type McpMethods,
  MODERN_PROTOCOL_VERSION,
} from './mcp-modern-revision.js'
import { type McpSkillsDeclaration, mcpSkillCatalog } from './mcp-skills.js'
import { type McpTasksOptions, withTasks } from './mcp-tasks.js'

const MCP_PATH = /^\/api\/agents\/([^/]+)\/mcp$/

/** Revisions served by default, newest first. `2026-07-28` goes through `mcp-modern-revision.ts`. */
const DEFAULT_PROTOCOL_VERSIONS: readonly string[] = [
  MODERN_PROTOCOL_VERSION,
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]

/** Options for {@link handleMcpToolsHttp}. */
export interface McpHttpOptions extends McpToolsOptions {
  /** Supported revisions, newest first. Default ['2026-07-28', '2025-06-18', '2025-03-26', '2024-11-05']. */
  readonly protocolVersions?: readonly string[]
}

/** An MCP `tools/list` descriptor with the tool's REAL input schema retained (M34 — no longer dropped). */
interface McpToolDescriptor {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** Build tool descriptors from the compiled tools, retaining each tool's real JSON-Schema input (M34). */
function toolDescriptors(tools: readonly CompiledTool[]): McpToolDescriptor[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    // The compiled tool already carries a JSON Schema (via `z.toJSONSchema()` in defineAgentTool).
    // Fall back to a permissive object only when a tool genuinely declared no schema.
    inputSchema:
      t.inputSchema && typeof t.inputSchema === 'object'
        ? (t.inputSchema as Record<string, unknown>)
        : { type: 'object', properties: {} },
  }))
}

/** Options for the MCP tool handlers. */
export interface McpToolsOptions {
  /** pre_tool_call hooks of these plugins run before each tools/call; a block answers a tool result with isError true and the plugin message. */
  plugins?: readonly Plugin[]
  /** The agent id handed to the hooks; `runId` is generated per call. Defaults to the server name. */
  hookContext?: { agentId: string }
  /**
   * How `initialize` describes this server besides its name: `version` defaults to the loopzero
   * version, and `title` (a display name) is sent only when given.
   */
  serverInfo?: { version?: string; title?: string }
  /** Lets a long `tools/call` answer with a task, to clients of 2026-07-28 that have the Tasks extension. */
  tasks?: McpTasksOptions
  /** Skills to publish, to clients of 2026-07-28 that have the Skills extension. */
  skills?: McpSkillsDeclaration
  /** Who is calling, once authenticated. Only the same caller can read or change a task. */
  subject?: string
}

/**
 * Run the plugins' `pre_tool_call` hooks; the refusal text, or `undefined` to allow. A throwing hook
 * refuses (fail closed), and so does a missing `loopzero-sdk`.
 *
 * The SDK is an optional peer of `loopzero`, so it is loaded here, where plugins need it, and never
 * at module level: a static import put it on the path of the main entry, and an app without the SDK
 * could not import `loopzero` at all.
 */
async function preToolCallRefusal(
  plugins: readonly Plugin[],
  ctx: PreToolCallContext,
): Promise<string | undefined> {
  let runPreToolCall: typeof RunPreToolCall
  try {
    ;({ runPreToolCall } = await import('loopzero-sdk'))
  } catch (err) {
    return `A pre_tool_call plugin is configured but loopzero-sdk could not be loaded, so the call was refused: ${
      err instanceof Error ? err.message : String(err)
    }`
  }
  try {
    return (await runPreToolCall(plugins, ctx))?.message
  } catch (err) {
    return `A pre_tool_call plugin failed, so the call was refused: ${
      err instanceof Error ? err.message : String(err)
    }`
  }
}

/** An MCP `CallToolResult` — `content[]` + `isError` (the shape MCP clients expect). */
interface CallToolResult {
  content: McpContentPart[]
  isError?: boolean
}

/** The MCP content parts this server emits: text, and base64 images from SDK image blocks. */
type McpContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** One SDK tool-result block (`loopzero-sdk` `ToolResultContentBlock`), as a handler returns it. */
type SdkContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

function isSdkContentBlock(value: unknown): value is SdkContentBlock {
  if (typeof value !== 'object' || value === null) return false
  const block = value as { type?: unknown; text?: unknown; source?: unknown }
  if (block.type === 'text') return typeof block.text === 'string'
  if (block.type !== 'image' || typeof block.source !== 'object' || block.source === null) {
    return false
  }
  const source = block.source as { type?: unknown; media_type?: unknown; data?: unknown }
  return (
    source.type === 'base64' &&
    typeof source.media_type === 'string' &&
    typeof source.data === 'string'
  )
}

/**
 * Shape a tool handler's result as MCP content. An array of SDK content blocks maps part for part
 * (an image block becomes an MCP `image` part); a string is one `text` part; anything else is its
 * JSON as one `text` part.
 */
function toMcpContent(result: unknown): McpContentPart[] {
  if (Array.isArray(result) && result.length > 0 && result.every(isSdkContentBlock)) {
    return result.map((block) =>
      block.type === 'text'
        ? { type: 'text', text: block.text }
        : { type: 'image', data: block.source.data, mimeType: block.source.media_type },
    )
  }
  return [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }]
}

/** Return the agent name when `urlPath` is the MCP endpoint, else `null`. */
export function isMcpPath(urlPath: string): string | null {
  const match = MCP_PATH.exec(urlPath)
  return match ? decodeURIComponent(match[1]) : null
}

type JsonRpcId = number | string | null

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: unknown
}

function isJsonRpcRequest(body: unknown): body is JsonRpcRequest {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { jsonrpc?: unknown }).jsonrpc === '2.0' &&
    typeof (body as { method?: unknown }).method === 'string'
  )
}

function isIdlessMessage(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    (body as { jsonrpc?: unknown }).jsonrpc === '2.0' &&
    !('id' in body)
  )
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * Execute an MCP `tools/call` against the compiled tools (M34). Finds the tool by name, runs its
 * handler with the supplied `arguments`, and shapes the result into a `CallToolResult`. An unknown
 * tool or a throwing handler yields `{ isError: true }` (MCP convention — the model sees the failure)
 * rather than a JSON-RPC crash.
 */
async function callTool(
  tools: readonly CompiledTool[],
  toolName: unknown,
  args: unknown,
  gates: {
    hitl?: ReadonlyMap<string, unknown>
    guard?: (toolName: string, args: unknown) => Promise<string | undefined>
  },
  signal?: AbortSignal,
): Promise<CallToolResult> {
  if (typeof toolName !== 'string') {
    return {
      content: [{ type: 'text', text: 'tools/call requires a string `name`.' }],
      isError: true,
    }
  }
  const tool = tools.find((t) => t.name === toolName)
  if (!tool) {
    return { content: [{ type: 'text', text: `Unknown tool: ${toolName}` }], isError: true }
  }
  // #99 — REFUSE a HITL-gated tool. The approval gate (`compiled.hitl`) lives in the SDK run-loop,
  // not in the raw tool handler; executing the handler here would BYPASS the human approval the web/
  // TUI surfaces enforce. Over MCP there is no approval mechanism, so a gated tool is not callable —
  // return an error result instead of running it unguarded (fail-closed, Rule 8).
  if (gates.hitl?.has(toolName)) {
    return {
      content: [
        {
          type: 'text',
          text: `Tool "${toolName}" requires human approval, which is not available over MCP. Refused.`,
        },
      ],
      isError: true,
    }
  }
  const refusal = await gates.guard?.(toolName, args)
  if (refusal !== undefined) {
    return { content: [{ type: 'text', text: refusal }], isError: true }
  }
  try {
    const result = await tool.handler(args, signal === undefined ? undefined : { signal })
    return { content: toMcpContent(result), isError: false }
  } catch (err) {
    return {
      content: [
        { type: 'text', text: err instanceof Error ? err.message : 'Tool execution failed' },
      ],
      isError: true,
    }
  }
}

/** `resources/read` (M30). */
function readResource(params: unknown, appResources: readonly AppResource[]): unknown {
  const uri = (params as { uri?: unknown } | undefined)?.uri
  if (typeof uri !== 'string') {
    throw new McpMethodError(-32602, 'resources/read requires a string `uri` param.')
  }
  const contents = readAppResource(appResources, uri)
  if (contents === null) throw new McpMethodError(-32602, `Resource not found: ${uri}`)
  return contents
}

/** What a JSON-RPC dispatch serves: compiled tools, their approval gate, and any App resources. */
interface McpServed {
  tools: readonly CompiledTool[]
  hitl?: ReadonlyMap<string, unknown>
  appResources: readonly AppResource[]
  options?: McpToolsOptions
  protocolVersions: readonly string[]
}

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id, result })
}

/** The client's requested revision when supported, else the newest one that has `initialize`. */
function negotiateVersion(params: unknown, served: readonly string[]): string {
  const versions = served.filter((version) => version !== MODERN_PROTOCOL_VERSION)
  const asked = (params as { protocolVersion?: unknown } | null | undefined)?.protocolVersion
  if (typeof asked === 'string' && versions.includes(asked)) return asked
  if (versions.length === 0) {
    throw new McpMethodError(-32022, `This server speaks only MCP ${MODERN_PROTOCOL_VERSION}.`)
  }
  return versions[0]
}

/** Who this server is and what it has, the same for every revision. */
function describeServer({ appResources, options }: McpServed, name: string) {
  const { version = LOOPZERO_VERSION, title } = options?.serverInfo ?? {}
  return {
    capabilities: { tools: {}, ...(appResources.length > 0 ? { resources: {} } : {}) },
    serverInfo: { name, version, ...(title === undefined ? {} : { title }) },
  }
}

/** `tools/call`: run the named tool behind the plugins' pre-call guard, if any. */
function handleToolsCall(
  served: McpServed,
  name: string,
  params: unknown,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  const p = params as { name?: unknown; arguments?: unknown } | undefined
  const plugins = served.options?.plugins
  const agentId = served.options?.hookContext?.agentId ?? name
  const guard =
    plugins && plugins.length > 0
      ? (toolName: string, args: unknown) =>
          preToolCallRefusal(plugins, {
            name: toolName,
            args: (args && typeof args === 'object' ? args : {}) as Record<string, unknown>,
            agentId,
            runId: globalThis.crypto.randomUUID(),
          })
      : undefined
  return callTool(served.tools, p?.name, p?.arguments ?? {}, { hitl: served.hitl, guard }, signal)
}

/** The methods every revision has. Shared by the agent and tool-list entry points. */
function methodsOf(served: McpServed, name: string): McpMethods {
  return {
    'tools/list': () => ({ tools: toolDescriptors(served.tools) }),
    'tools/call': (params, signal) => handleToolsCall(served, name, params, signal),
    'resources/list': () => ({ resources: buildResourceDescriptors(served.appResources) }),
    'resources/read': (params) => readResource(params, served.appResources),
  }
}

/** Answer one validated request, in the revision it came in. */
async function dispatchMcp(
  served: McpServed,
  name: string,
  body: JsonRpcRequest,
  request?: Request,
): Promise<Response> {
  const described = describeServer(served, name)
  const methods = methodsOf(served, name)
  if (
    served.protocolVersions.includes(MODERN_PROTOCOL_VERSION) &&
    (await isModernRequest(body, request))
  ) {
    const skills = served.options?.skills
    const server = {
      ...described,
      methods,
      ...(skills === undefined ? {} : { skills: await mcpSkillCatalog(skills) }),
    }
    return answerModernRequest(withTasks(server, served.options, { name, body }), body, request)
  }
  const legacyMethods: McpMethods = {
    ...methods,
    initialize: (params) => ({
      protocolVersion: negotiateVersion(params, served.protocolVersions),
      ...described,
    }),
    ping: () => ({}),
  }
  const { id, method, params } = body
  const answer = Object.hasOwn(legacyMethods, method) ? legacyMethods[method] : undefined
  if (answer === undefined) throw new McpMethodError(-32601, `Method not found: ${method}`)
  // A client that drops the HTTP request aborts its signal, and with it the tool the call runs.
  return rpcResult(id, await answer(params, request?.signal))
}

/** Validate the envelope, then run `serve` and map any throw to a `-32603` error envelope. */
async function runMcp(
  body: unknown,
  serve: (req: JsonRpcRequest) => Promise<Response>,
): Promise<Response> {
  // A message without `id` (notification or client response) gets no JSON-RPC reply.
  if (isIdlessMessage(body)) return new Response(null, { status: 202 })
  if (!isJsonRpcRequest(body)) {
    return jsonResponse({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    })
  }
  try {
    return await serve(body)
  } catch (err) {
    return jsonResponse({
      jsonrpc: '2.0',
      id: body.id,
      error: {
        code: err instanceof McpMethodError ? err.code : -32603,
        message: err instanceof Error ? err.message : 'Internal error',
      },
    })
  }
}

/**
 * Handle one MCP JSON-RPC request for an agent module. A 2025 request always gets a 200 JSON-RPC
 * envelope; a 2026-07-28 one gets the status that revision gives its errors. Pass the HTTP
 * `request` the body came in, so the headers that revision asks for are checked against it.
 *
 * M30 — `appResources` (optional) are the agent's declared `ui://` App resources; when present the
 * server advertises `capabilities.resources` and answers `resources/list` + `resources/read`.
 */
export function handleMcpJsonRpc(
  mod: unknown,
  name: string,
  body: unknown,
  appResources: readonly AppResource[] = [],
  options?: McpToolsOptions & { readonly request?: Request },
): Promise<Response> {
  return runMcp(body, async (req) => {
    const compiled = compileLoadedAgentModule(
      await resolveAgentModule(mod),
      `mcp server for "${name}"`,
    )
    return dispatchMcp(
      {
        tools: compiled.tools,
        hitl: compiled.hitl,
        appResources,
        protocolVersions: DEFAULT_PROTOCOL_VERSIONS,
        options,
      },
      name,
      req,
      options?.request,
    )
  })
}

/** Throw on the first duplicate tool name: an MCP client could not tell the two apart. */
function assertUniqueToolNames(tools: readonly CustomTool[]): void {
  const seen = new Set<string>()
  for (const t of tools) {
    if (seen.has(t.name)) throw new Error(`Duplicate MCP tool name: "${t.name}"`)
    seen.add(t.name)
  }
}

/**
 * Handle one MCP JSON-RPC request for a plain list of tools (no agent module). Same JSON-RPC
 * handling as {@link handleMcpJsonRpc}; advertises `capabilities.tools` only (no resources).
 *
 * There is NO approval gate: a list of tools carries no human-approval policy, so none is refused as
 * "requires human approval". Whoever passes a tool in decides it may run unattended.
 *
 * @throws when two tools share a name (checked when called, before any request is answered).
 */
export function handleMcpToolsJsonRpc(
  tools: readonly CustomTool[],
  name: string,
  body: unknown,
  options?: McpToolsOptions,
): Promise<Response> {
  assertUniqueToolNames(tools)
  const served: McpServed = {
    tools: tools as readonly CompiledTool[],
    appResources: [],
    protocolVersions: DEFAULT_PROTOCOL_VERSIONS,
    options,
  }
  return runMcp(body, (req) => dispatchMcp(served, name, req))
}

function rpcErrorResponse(status: number, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * Parse an HTTP body as one JSON-RPC message: `-32700` (400) for bad JSON, `-32600` (400) for a
 * batch. Returns the parsed message, or the error `Response` to send.
 */
export async function parseMcpHttpBody(
  request: Request,
): Promise<{ body: unknown } | { error: Response }> {
  let body: unknown
  try {
    body = JSON.parse(await request.text())
  } catch {
    return { error: rpcErrorResponse(400, -32700, 'Parse error') }
  }
  if (Array.isArray(body)) {
    return { error: rpcErrorResponse(400, -32600, 'Batch requests are not supported') }
  }
  return { body }
}

/**
 * Full HTTP handling of one MCP request over a list of tools: 405 (`allow: POST`) for other
 * methods, 400 for bad JSON (`-32700`) or a batch (`-32600`), 202 with an empty body for a
 * notification, otherwise the JSON-RPC envelope. `initialize` negotiates the protocol version.
 *
 * @throws when two tools share a name.
 */
export async function handleMcpToolsHttp(
  tools: readonly CustomTool[],
  name: string,
  request: Request,
  options: McpHttpOptions = {},
): Promise<Response> {
  assertUniqueToolNames(tools)
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: 'POST' } })
  }
  const parsed = await parseMcpHttpBody(request)
  if ('error' in parsed) return parsed.error
  const served: McpServed = {
    tools: tools as readonly CompiledTool[],
    appResources: [],
    protocolVersions: options.protocolVersions ?? DEFAULT_PROTOCOL_VERSIONS,
    options,
  }
  return runMcp(parsed.body, (req) => dispatchMcp(served, name, req, request))
}
