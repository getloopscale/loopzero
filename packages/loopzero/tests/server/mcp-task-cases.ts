/** What an MCP client sees of a long tool call, whichever store keeps the tasks. */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { CustomTool } from 'loopzero-sdk'
import { expect, vi } from 'vitest'
import { z } from 'zod'

import { handleMcpToolsHttp } from '../../src/server/agent/mcp-handler.js'
import { type McpTaskStore, setMcpTaskStore } from '../../src/server/agent/mcp-task-store.js'
import { askMcpClient, type McpTasksOptions } from '../../src/server/agent/mcp-tasks.js'

const TASKS = 'io.modelcontextprotocol/tasks'
const ANY = z.looseObject({})

export type Wire = Record<string, unknown> & {
  taskId: string
  status: string
  inputRequests: Record<string, { method: string; params: { message: string } }>
}

type Handler = (input: unknown, ctx?: { signal?: AbortSignal }) => unknown

const tool = (name: string, handler: Handler): CustomTool =>
  ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    handler,
  }) as unknown as CustomTool

export interface TaskClient {
  call(name: string): Promise<Wire>
  task(method: 'get' | 'update' | 'cancel', params: Record<string, unknown>): Promise<Wire>
  until(taskId: string, status: string): Promise<Wire>
  close(): Promise<void>
}

/** The official client, declaring what it can do, in front of a server with these tools. */
export async function taskClient(
  handlers: Record<string, Handler>,
  options: McpTasksOptions = { mode: 'always' },
  { subject, declares = true }: { subject?: string; declares?: boolean } = {},
): Promise<TaskClient> {
  const tools = Object.entries(handlers).map(([name, handler]) => tool(name, handler))
  const client = new Client(
    { name: 'probe', version: '1' },
    {
      versionNegotiation: { mode: { pin: '2026-07-28' } },
      capabilities: declares ? { elicitation: {}, extensions: { [TASKS]: {} } } : {},
    },
  )
  client.acceptResultType('tools/call', 'task')
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://app.test/mcp'), {
      fetch: (url, init) =>
        handleMcpToolsHttp(tools, 'app', new Request(url, init), {
          tasks: options,
          ...(subject === undefined ? {} : { subject }),
        }),
    }),
  )
  const send = async (method: string, params: Record<string, unknown>): Promise<Wire> =>
    (await client.request({ method, params }, ANY)) as Wire
  return {
    call: (name) => send('tools/call', { name, arguments: {} }),
    task: (method, params) => send(`tasks/${method}`, params),
    until: (taskId, status) =>
      vi.waitFor(
        async () => {
          const task = await send('tasks/get', { taskId })
          expect(task.status).toBe(status)
          return task
        },
        { timeout: 8_000, interval: 50 },
      ),
    close: () => client.close(),
  }
}

/** A tool that ends when the test says so. */
export function held(): {
  handler: Handler
  release: (text: string) => void
  aborted: () => boolean | undefined
} {
  let release!: (text: string) => void
  let signal: AbortSignal | undefined
  const result = new Promise<string>((resolve) => {
    release = resolve
  })
  return {
    handler: (_input, ctx) => {
      signal = ctx?.signal
      return result
    },
    release: (text) => {
      release(text)
    },
    aborted: () => signal?.aborted,
  }
}

export async function completesOnALaterPoll(store: McpTaskStore): Promise<void> {
  setMcpTaskStore(store)
  const slow = held()
  const client = await taskClient({ slow: slow.handler })

  const created = await client.call('slow')
  const polled = await client.task('get', { taskId: created.taskId })
  slow.release('done')
  const completed = await client.until(created.taskId, 'completed')

  expect(created).toMatchObject({ resultType: 'task', status: 'working' })
  expect(polled.status).toBe('working')
  expect(completed.result).toEqual({ content: [{ type: 'text', text: 'done' }], isError: false })
  await client.close()
}

export async function waitsForTheClientsAnswer(store: McpTaskStore): Promise<void> {
  setMcpTaskStore(store)
  const client = await taskClient({
    greet: async () => {
      const answer = await askMcpClient({
        message: 'Your name?',
        requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
      })
      return `${answer.action} ${String(answer.content?.name)}`
    },
  })

  const { taskId } = await client.call('greet')
  const waiting = await client.until(taskId, 'input_required')
  const [[key, request]] = Object.entries(waiting.inputRequests)
  await client.task('update', {
    taskId,
    inputResponses: { [key]: { action: 'accept', content: { name: 'Ana' } }, other: {} },
  })
  const completed = await client.until(taskId, 'completed')

  expect(request).toMatchObject({ method: 'elicitation/create', params: { message: 'Your name?' } })
  expect(completed.result).toMatchObject({ content: [{ text: 'accept Ana' }] })
  await client.close()
}

export async function cancelStopsTheTool(store: McpTaskStore): Promise<void> {
  setMcpTaskStore(store)
  const slow = held()
  const client = await taskClient({ slow: slow.handler })

  const { taskId } = await client.call('slow')
  await client.task('cancel', { taskId })
  slow.release('too late')

  expect(slow.aborted()).toBe(true)
  expect((await client.until(taskId, 'cancelled')).result).toBeUndefined()
  await client.close()
}

/** The instance running the tool is gone: nobody says the task is alive. */
export async function aTaskNobodyRunsFails(store: McpTaskStore): Promise<void> {
  setMcpTaskStore(store)
  const client = await taskClient({})
  const now = Date.now()
  const taskId = globalThis.crypto.randomUUID()
  await store.create({
    taskId,
    owner: JSON.stringify(['app', null]),
    createdAt: now - 60_000,
    lastUpdatedAt: now - 60_000,
    aliveAt: now - 60_000,
    expiresAt: now + 60_000,
    status: 'working',
    inputResponses: {},
  })

  const task = await client.task('get', { taskId })

  expect(task).toMatchObject({ status: 'failed', error: { code: -32603 } })
  await client.close()
}

export async function anExpiredTaskIsUnknown(store: McpTaskStore): Promise<void> {
  setMcpTaskStore(store)
  const slow = held()
  const client = await taskClient({ slow: slow.handler }, { mode: 'always', ttlMs: 300 })

  const { taskId } = await client.call('slow')
  await new Promise((resolve) => setTimeout(resolve, 350))

  await expect(client.task('get', { taskId })).rejects.toThrow('Task not found')
  await client.close()
}
