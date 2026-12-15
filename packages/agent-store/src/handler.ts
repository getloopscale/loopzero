import { z } from 'zod'

import { agentConfigSchema } from './config.js'
import {
  AgentConfigError,
  AgentConflictError,
  AgentNotActiveError,
  AgentNotFoundError,
} from './errors.js'
import type { AgentStore } from './store.js'

export interface AgentStoreHandlerOptions {
  /** Where the routes are mounted. Default `/api/agent-store`. */
  readonly basePath?: string
  /** Who is saving, for the version's `author`. The request body cannot say it. */
  readonly author?: (request: Request) => string | undefined | Promise<string | undefined>
}

const change = { config: agentConfigSchema, note: z.string().optional() }
const createBody = z.strictObject({ ...change, id: z.string() })
const updateBody = z.strictObject({ ...change, basedOn: z.int().positive().optional() })
const activateBody = z.strictObject({ version: z.int().positive() })

async function read<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  const body: unknown = await request.json().catch(() => undefined)
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new AgentConfigError(z.prettifyError(parsed.error))
  return parsed.data
}

function failure(error: unknown): Response {
  const known = [
    [AgentNotFoundError, 404, 'AGENT_NOT_FOUND'],
    [AgentNotActiveError, 409, 'AGENT_NOT_ACTIVE'],
    [AgentConflictError, 409, 'AGENT_CONFLICT'],
    [AgentConfigError, 400, 'AGENT_CONFIG_INVALID'],
  ] as const
  for (const [type, status, code] of known) {
    if (error instanceof type) {
      return Response.json({ error: { code, message: error.message } }, { status })
    }
  }
  throw error
}

/**
 * The store over HTTP, for the app's own editor and for the devtools. It decides nothing about who may
 * call it: whoever can reach it can change what the agents say, so put it behind a route `policy`.
 *
 * - `GET  <base>`: the agents, and the tools and models a configuration may name.
 * - `POST <base>`: create, from `{ id, config, note? }`.
 * - `GET  <base>/:id`: one agent and its versions.
 * - `POST <base>/:id/versions`: save a version, from `{ config, note?, basedOn? }`.
 * - `POST <base>/:id/activate`: `{ version }`.
 */
export function createAgentStoreHandler(
  store: AgentStore,
  { basePath = '/api/agent-store', author }: AgentStoreHandlerOptions = {},
): (request: Request) => Promise<Response> {
  const routes: Record<string, (request: Request, id: string) => Promise<Response>> = {
    'GET ': async () => Response.json({ agents: await store.list(), offers: store.offers }),
    'POST ': async (request) => {
      const body = await read(request, createBody)
      const version = await store.create({ ...body, author: await author?.(request) })
      return Response.json({ version }, { status: 201 })
    },
    'GET :id': async (_request, id) => {
      const [agent, versions] = await Promise.all([store.get(id), store.listVersions(id)])
      return Response.json({ agent, versions })
    },
    'POST :id/versions': async (request, id) => {
      const body = await read(request, updateBody)
      const version = await store.update(id, { ...body, author: await author?.(request) })
      return Response.json({ version }, { status: 201 })
    },
    'POST :id/activate': async (request, id) => {
      const { version } = await read(request, activateBody)
      return Response.json({ agent: await store.activate(id, version) })
    },
  }
  return async (request) => {
    const { pathname } = new URL(request.url)
    const inside = pathname === basePath || pathname.startsWith(`${basePath}/`)
    const [id = '', ...rest] = pathname.slice(basePath.length + 1).split('/')
    const path = [id && ':id', ...rest].join('/')
    const route = inside ? routes[`${request.method} ${path}`] : undefined
    if (route === undefined) {
      const error = { code: 'NOT_FOUND', message: 'No such route of the agent store.' }
      return Response.json({ error }, { status: 404 })
    }
    try {
      return await route(request, id)
    } catch (error) {
      return failure(error)
    }
  }
}
