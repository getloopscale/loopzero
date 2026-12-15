import {
  Client,
  type JSONRPCMessage,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client'
import { fn, Workflow } from 'loopzero-sdk/workflow'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { defineAgent } from '../../../agents/src/bridge/define-agent.js'
import { serveMcpStdio } from '../../src/server/agent/mcp-stdio.js'
import {
  createInMemoryMcpTaskStore,
  setMcpTaskStore,
} from '../../src/server/agent/mcp-task-store.js'
import {
  askMcpClient,
  canAskMcpClient,
  McpClientInputUnavailableError,
} from '../../src/server/agent/mcp-tasks.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../src/server/agent/serve-aux-routes.js'
import { createWorkflowTool } from '../../src/server/agent/workflow-tool.js'
import {
  anExpiredTaskIsUnknown,
  aTaskNobodyRunsFails,
  cancelStopsTheTool,
  completesOnALaterPoll,
  held,
  taskClient,
  waitsForTheClientsAnswer,
} from './mcp-task-cases.js'

afterEach(() => {
  setMcpTaskStore(undefined)
})

describe('MCP tasks', () => {
  it('long running agent tool returns a task that completes on a later poll', () =>
    completesOnALaterPoll(createInMemoryMcpTaskStore()))
  it('waits for the client to answer', () => waitsForTheClientsAnswer(createInMemoryMcpTaskStore()))
  it('stops the tool of a cancelled task', () => cancelStopsTheTool(createInMemoryMcpTaskStore()))
  it('fails a task whose instance stopped', () =>
    aTaskNobodyRunsFails(createInMemoryMcpTaskStore()))
  it('forgets an expired task', () => anExpiredTaskIsUnknown(createInMemoryMcpTaskStore()))

  it('answers in the call when the tool ends within the window', async () => {
    const client = await taskClient({ quick: () => 'now' }, {})

    expect(await client.call('quick')).toMatchObject({ content: [{ type: 'text', text: 'now' }] })
  })

  it('answers with a task when the tool outlasts the window', async () => {
    const slow = held()
    const client = await taskClient({ slow: slow.handler }, { syncWindowMs: 20 })

    expect(await client.call('slow')).toMatchObject({ resultType: 'task', status: 'working' })
    slow.release('done')
  })

  it('answers with a task as soon as the tool asks for something', async () => {
    const ask = () => askMcpClient({ message: '?', requestedSchema: { type: 'object' } })
    const client = await taskClient({ ask }, { syncWindowMs: 60_000 })

    const created = await client.call('ask')

    expect(created).toMatchObject({ resultType: 'task', status: 'input_required' })
    await client.task('cancel', { taskId: created.taskId })
  })

  it('waits for the tool that is turned off by name', async () => {
    const client = await taskClient(
      { quick: () => 'now' },
      { mode: 'always', tools: { quick: 'off' } },
    )

    expect(await client.call('quick')).not.toHaveProperty('taskId')
  })

  it('never gives a task to a client that did not declare the extension', async () => {
    const client = await taskClient(
      { quick: () => String(canAskMcpClient()) },
      { mode: 'always' },
      { declares: false },
    )

    expect(await client.call('quick')).toMatchObject({ content: [{ text: 'false' }] })
  })

  it('hides a task from another caller', async () => {
    const slow = held()
    const ana = await taskClient({ slow: slow.handler }, undefined, { subject: 'ana' })
    const bob = await taskClient({}, undefined, { subject: 'bob' })

    const { taskId } = await ana.call('slow')

    await expect(bob.task('get', { taskId })).rejects.toThrow('Task not found')
    await expect(bob.task('cancel', { taskId })).rejects.toThrow('Task not found')
    expect((await ana.task('get', { taskId })).status).toBe('working')
    slow.release('done')
  })

  it('refuses a question where no MCP client can answer', async () => {
    const question = askMcpClient({ message: '?', requestedSchema: { type: 'object' } })

    await expect(question).rejects.toBeInstanceOf(McpClientInputUnavailableError)
  })

  it('suspends a workflow until the client answers', async () => {
    const workflow = Workflow.create<string, string>({ name: 'publish' })
      .then<string>(fn<string, string>('draft', (topic) => `draft of ${topic}`))
      .suspend({ id: 'approve', decision: 'approved' })
      .then<string>(fn<string, string>('publish', (draft) => `${draft}, published`))
      .commit()
    const publish = createWorkflowTool(
      { run: () => workflow.run('news') },
      {
        name: 'publish',
        description: 'Publishes',
        whenSuspended: async (run) => {
          const { action } = await askMcpClient({
            message: 'Publish it?',
            requestedSchema: { type: 'object', properties: {} },
          })
          const payload = { approved: action === 'accept' }
          return Workflow.resume({ workflow, runId: String(run.id), payload })
        },
      },
    )
    const client = await taskClient({ publish: () => publish.handler({}) })

    const { taskId } = await client.call('publish')
    const { inputRequests } = await client.until(taskId, 'input_required')
    const inputResponses = { [Object.keys(inputRequests)[0]]: { action: 'accept', content: {} } }
    await client.task('update', { taskId, inputResponses })

    expect((await client.until(taskId, 'completed')).result).toMatchObject({
      content: [{ text: 'draft of news, published' }],
    })
  })
})

describe('an agent that exports mcpTasks', () => {
  const slowAgent = (handler: () => Promise<string>) => ({
    mcp: true,
    mcpTasks: { mode: 'always' },
    default: defineAgent({
      model: 'claude-sonnet-4-6',
      tools: [
        {
          name: 'slow',
          description: 'Takes long',
          inputSchema: { type: 'object', properties: {} },
          handler,
        },
      ],
    }),
  })

  async function statusesOver(transport: Transport): Promise<unknown[]> {
    const client = new Client(
      { name: 'probe', version: '1' },
      {
        versionNegotiation: { mode: { pin: '2026-07-28' } },
        capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } },
      },
    )
    client.acceptResultType('tools/call', 'task')
    await client.connect(transport)
    const any = z.looseObject({})
    const params = { name: 'slow', arguments: {} }
    const { taskId } = await client.request({ method: 'tools/call', params }, any)
    const polled = await client.request({ method: 'tasks/get', params: { taskId } }, any)
    await client.request({ method: 'tasks/cancel', params: { taskId } }, any)
    const cancelled = await client.request({ method: 'tasks/get', params: { taskId } }, any)
    await client.close()
    return [polled.status, cancelled.status]
  }

  it('serves them on its MCP route', async () => {
    const agent = { name: 'ops', filePath: '/agents/ops.ts', agentPath: '/api/agents/ops' }
    const deps = {
      agents: [agent],
      loadModule: () => Promise.resolve(slowAgent(held().handler as () => Promise<string>)),
      baseUrl: 'https://shop.example',
      csrfMode: 'off',
      resolveSubject: () => Promise.resolve({ id: 'ana' }),
    } as unknown as Parameters<typeof matchAgentAuxRoute>[2]
    const transport = new StreamableHTTPClientTransport(
      new URL('https://shop.example/api/agents/ops/mcp'),
      {
        fetch: async (url, init) => {
          const request = new Request(url, init)
          const path = new URL(request.url).pathname
          const route = await matchAgentAuxRoute(request.method, path, deps)
          if (route === null) return new Response(null, { status: 404 })
          return serveMatchedAuxRoute(route, request, deps)
        },
      },
    )

    expect(await statusesOver(transport)).toEqual(['working', 'cancelled'])
  })

  it('serves them over stdio', async () => {
    const mod = slowAgent(held().handler as () => Promise<string>)
    const transport: Transport = {
      start: () => Promise.resolve(),
      close: () => Promise.resolve(),
      send: (message) =>
        serveMcpStdio(
          mod,
          'ops',
          [],
          {
            lines: (async function* () {
              yield await Promise.resolve(JSON.stringify(message))
            })(),
            write: (line) => transport.onmessage?.(JSON.parse(line) as JSONRPCMessage),
          },
          { tasks: mod.mcpTasks as { mode: 'always' } },
        ),
    }

    expect(await statusesOver(transport)).toEqual(['working', 'cancelled'])
  })
})
