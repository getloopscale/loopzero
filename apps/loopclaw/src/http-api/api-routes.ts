import type { CustomTool } from 'loopzero-sdk'
import {
  completeFromTurnRunner,
  createOpenAICompatibleRoutes,
  createToolInvokeRoute,
} from 'loopzero-agents/bridge'

import { bearerCheck } from 'loopzero-http/guards'
import type { PartialHandler } from '../control-plane/http-dispatch.js'
import { createTurnRunner, type WithAgent } from '../control-plane/turn.js'
import { handleMcpRequest } from '../mcp/serve-tools.js'
import { vetoToolCall } from '../tools/path-veto.js'
import type { ToolSettings } from '../tools/tool-settings.js'

export interface LoopClawApiOptions {
  /** `LOOPCLAW_CONTROL_TOKEN`: every API request carries it as a bearer token (plan D3). */
  readonly token: string
  /** `LOOPCLAW_MODEL`, the one model `/v1/models` lists and a chat request may name. */
  readonly model: string
  /** Builds the agent of one chat completion: a chat surface, so one that holds no tool (B-382). */
  readonly withAgent: WithAgent
  /** The one setting both the tool list and the path veto are derived from, so they cannot disagree. */
  readonly toolSettings: ToolSettings
  /**
   * A fresh copy of the tools a `/control` agent holds (`controlAgentToolOptions(...).tools`, so
   * `run_code` and `delegate_all` too), built per request so the HTTP set is theirs by construction.
   */
  readonly controlTools: () => readonly CustomTool[]
  readonly stderr: (line: string) => void
}

const API_PATHS: ReadonlySet<string> = new Set(['/v1/models', '/v1/chat/completions', '/tools/invoke', '/mcp'])

function unauthorized(): Response {
  return Response.json(
    // `ok: false` too, so the tool route's 401 has the shape of its every other answer.
    { ok: false, error: { type: 'unauthorized', message: 'a bearer token is required' } },
    { status: 401, headers: { 'www-authenticate': 'Bearer' } },
  )
}

/**
 * The `complete` port over one LoopClaw turn (`createTurnRunner`, which records usage under the
 * model): a run the SDK cancelled answers with the text streamed so far, and a failed turn's reason
 * goes to stderr only, while the client gets 502.
 */
function completeWith(options: LoopClawApiOptions): ReturnType<typeof completeFromTurnRunner> {
  return completeFromTurnRunner(createTurnRunner(options.withAgent, [], options.model), {
    onCancelled: 'complete',
    onFailure: (reason) => options.stderr(`loopclaw: http api turn failed: ${reason}`),
  })
}

/**
 * The tool route of one request (plan D5): a fresh `/control` tool list, as each `/control` agent gets, so a
 * todolist is never shared between two callers; the path veto the plugin applies (D2); the schema
 * check (D4) is the route's default, which names the first issue as `<path>: <message>`.
 */
function toolRouteFor(options: LoopClawApiOptions): PartialHandler {
  const settings = options.toolSettings
  return createToolInvokeRoute({
    tools: options.controlTools(),
    veto: (name, args) => vetoToolCall(name, args, settings),
  })
}

/**
 * LoopClaw's HTTP API: the OpenAI-compatible `/v1/models` and `/v1/chat/completions`, and
 * `/tools/invoke` with exactly the `/control` tools. Every request to those paths needs the control
 * token, checked before the body is read and before any agent exists (401 otherwise); any other
 * path answers `undefined`, so the listener tries its next handler.
 */
export function createLoopClawApi(options: LoopClawApiOptions): PartialHandler {
  const accepts = bearerCheck(options.token)
  const openai = createOpenAICompatibleRoutes({ models: [options.model], complete: completeWith(options) })
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (!API_PATHS.has(pathname)) return undefined
    if (!accepts(request.headers.get('authorization') ?? undefined)) return unauthorized()
    if (pathname === '/mcp') return handleMcpRequest(options.controlTools(), options.toolSettings, request)
    return pathname === '/tools/invoke' ? toolRouteFor(options)(request) : openai(request)
  }
}

/** The API while `LOOPCLAW_CONTROL_TOKEN` is set, or `undefined` (its paths then answer 404). */
export function loopClawApiFor(token: string | undefined, options: Omit<LoopClawApiOptions, 'token'>): PartialHandler | undefined {
  return token === undefined ? undefined : createLoopClawApi({ ...options, token })
}
