import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'

import type { CustomTool } from '@getloopscale/loopzero-sdk'
import { handleMcpToolsJsonRpc, serveMcpToolsStdio } from 'loopzero/server/agent'

import { LoopBotConfigError } from '../control-plane/errors.js'
import { loadConfiguration } from '../config-file.js'
import { vetoToolCall } from '../tools/path-veto.js'
import { buildTools } from '../tools/tool-registry.js'
import { resolveToolSettings, type ToolSettings } from '../tools/tool-settings.js'

/** The `serverInfo.name` LoopBot answers an MCP client with. */
export const MCP_SERVER_NAME = 'loopbot'

/**
 * `tools` with the state-directory veto in front of each handler. An MCP call skips the SDK's
 * `pre_tool_call` plugins, so the veto the agents get from `pathVetoPlugin` is applied here (OC-67).
 */
export function vetoedTools(tools: readonly CustomTool[], settings: ToolSettings): CustomTool[] {
  return tools.map((tool) => ({
    ...tool,
    handler: (input: Record<string, unknown>, ctx?: unknown) => {
      const refusal = vetoToolCall(tool.name, input, settings)
      if (refusal !== undefined) throw new Error(refusal)
      return (
        tool.handler as (
          input: Record<string, unknown>,
          ctx?: unknown,
        ) => ReturnType<CustomTool['handler']>
      )(input, ctx)
    },
  })) as CustomTool[]
}

/** One MCP JSON-RPC request answered over the `/control` tools, for the authenticated `/mcp` route. */
export async function handleMcpRequest(
  tools: readonly CustomTool[],
  settings: ToolSettings,
  request: Request,
): Promise<Response> {
  if (request.method !== 'POST')
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } })
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { status: 400 },
    )
  }
  return handleMcpToolsJsonRpc(vetoedTools(tools, settings), MCP_SERVER_NAME, body)
}

export interface McpCommandIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly cwd: string
  readonly stdin: Readable | NodeJS.ReadableStream
  readonly stdout: Writable
}

/**
 * `loopbot mcp`: LoopBot's tools served over MCP on stdin and stdout until stdin ends. The tool
 * set is `buildTools` for the configured environment, so host-changing tools exist only under
 * `LOOPBOT_HOST_TOOLS=on`, exactly as for an agent.
 */
export async function serveMcpStdio(io: McpCommandIo): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  // A grant from `loopbot attach` expires: a server started after it, or still running at it, stops.
  const expires =
    env.LOOPBOT_MCP_EXPIRES_AT === undefined ? undefined : Date.parse(env.LOOPBOT_MCP_EXPIRES_AT)
  if (expires !== undefined && !(expires > Date.now()))
    throw new LoopBotConfigError('the MCP grant has expired; run loopbot attach again', {
      variable: 'LOOPBOT_MCP_EXPIRES_AT',
    })
  const settings = resolveToolSettings(env, io.cwd)
  const tools = vetoedTools(buildTools(settings), settings)
  const lines = createInterface({ input: io.stdin as Readable })
  const timer =
    expires === undefined
      ? undefined
      : setTimeout(() => lines.close(), Math.min(expires - Date.now(), 2 ** 31 - 1))
  try {
    await serveMcpToolsStdio(tools, MCP_SERVER_NAME, {
      lines,
      write: (line) => void io.stdout.write(line),
    })
  } finally {
    clearTimeout(timer)
  }
}
