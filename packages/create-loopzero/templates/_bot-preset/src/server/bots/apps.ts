import { mcpToolApprovals } from 'loopzero-agents/bridge'
import { connectMcpServer, type McpTool } from 'loopzero-sdk/mcp'
import type { McpHttpServerConfig } from 'loopzero-sdk'
import { z } from 'zod'

import type { AppView } from '../../shared/bots.js'
import { APPROVAL_WAIT_MS } from './approvals.js'
import { jsonFile } from './store.js'
import { type Bot, freeHandle } from './team.js'

const appSchema = z.object({
  /** Short, with no `_`: the model reads a tool as `mcp_<id>_<tool>`. */
  id: z.string(),
  name: z.string(),
  url: z.string(),
  token: z.string(),
  /** The tools the owner saw when connecting. One the app adds later waits for a new look. */
  tools: z.array(z.string()),
  asks: z.boolean(),
})
type App = z.infer<typeof appSchema>

/** The apps each bot may use, by handle. */
const file = jsonFile<Record<string, App[]>>(
  'apps.json',
  z.record(z.string(), z.array(appSchema)),
  () => ({}),
)

const readApps = async (handle: string) => (await file.read())[handle] ?? []

const change = (handle: string, next: (apps: App[]) => App[]) =>
  file.update((all) => ({ ...all, [handle]: next(all[handle] ?? []) }))

const configOf = ({ url, token }: Pick<App, 'url' | 'token'>): McpHttpServerConfig => ({
  url,
  ...(token === '' ? {} : { headers: { Authorization: `Bearer ${token}` } }),
})

/** The name the model calls a tool by, or `undefined` for a name that cannot be written that way. */
function callName(id: string, tool: string): string | undefined {
  const name = `mcp_${id}_${tool}`
  return /^[\w-]{1,64}$/.test(name) ? name : undefined
}

/** The app and the tool behind a name the model called, or `undefined` for a tool of our own. */
export function appToolOf(name: string): { app: string; tool: string } | undefined {
  const [, app, tool] = /^mcp_([a-z0-9-]+)_(.+)$/.exec(name) ?? []
  return app === undefined || tool === undefined ? undefined : { app, tool }
}

async function toolsAt(app: Pick<App, 'id' | 'name' | 'url' | 'token'>): Promise<string[]> {
  let offered: McpTool[]
  try {
    const connection = await connectMcpServer(app.id, configOf(app))
    try {
      offered = await connection.listTools()
    } finally {
      await connection.close()
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new AppError(`${app.name} did not answer: ${reason}`)
  }
  const tools = offered.map((one) => one.name).filter((one) => callName(app.id, one) !== undefined)
  if (tools.length === 0) throw new AppError(`${app.name} has no tool a bot can use.`)
  return tools
}

/** The app could not be connected. The message is for the owner. */
export class AppError extends Error {}

/** Connect an app over MCP. It is asked for its tools first, so a wrong address is not kept. */
export async function connectApp(
  handle: string,
  asked: { name: string; url: string; token: string },
): Promise<void> {
  const taken = (await readApps(handle)).map((one) => one.id)
  const app = { ...asked, id: freeHandle(asked.name.slice(0, 16), taken) }
  const tools = await toolsAt(app)
  await change(handle, (apps) => [...apps, { ...app, tools, asks: true }])
}

/** Look at the app again, for tools that came or went. */
export async function refreshApp(handle: string, id: string): Promise<void> {
  const app = (await readApps(handle)).find((one) => one.id === id)
  if (app === undefined) throw new AppError('This app was already disconnected.')
  const tools = await toolsAt(app)
  await change(handle, (apps) => apps.map((one) => (one.id === id ? { ...one, tools } : one)))
}

export async function setAppAsks(handle: string, id: string, asks: boolean): Promise<void> {
  await change(handle, (apps) => apps.map((one) => (one.id === id ? { ...one, asks } : one)))
}

export async function disconnectApp(handle: string, id: string): Promise<void> {
  await change(handle, (apps) => apps.filter((one) => one.id !== id))
}

export async function disconnectAppsOf(handle: string): Promise<void> {
  await file.update(({ [handle]: _gone, ...rest }) => rest)
}

/** What the screen shows. The token stays on the server. */
export async function appsOf(handle: string): Promise<AppView[]> {
  return (await readApps(handle)).map(({ token: _token, ...view }) => view)
}

/** The apps of a bot as its agent takes them: only the known tools, each with its question. */
export async function appAccessOf(bot: Bot) {
  const apps = await readApps(bot.handle)
  const servers = apps.map((app) => [app.id, { ...configOf(app), tools: { include: app.tools } }])
  const questions = apps.flatMap((app) =>
    (app.asks ? app.tools : []).flatMap((tool) => {
      const name = callName(app.id, tool)
      if (name === undefined) return []
      const question = `Let ${bot.profile.name} use ${tool} in ${app.name}?`
      return [[name, { question, timeout: APPROVAL_WAIT_MS, onTimeout: 'abort' as const }]]
    }),
  )
  return {
    servers: Object.fromEntries(servers) as Record<string, McpHttpServerConfig>,
    approvals: mcpToolApprovals(Object.fromEntries(questions)),
  }
}
