/**
 * getloopscale/loopzero#172 — a tool that pauses its own call with `ctx.suspend(payload)` is served
 * like a gated call: the run records a durable approval and tells the client what the tool asked, the
 * app is rebuilt over the same directories, and `approve` with a `payload` resumes the tool with that
 * payload as its `resumeData`.
 *
 * Nothing is mocked: the real `loopzero-sdk` runs the loop against an OpenAI-compatible server on
 * loopback, and every step between the tool and the wire is production code.
 */
import 'reflect-metadata'

import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { SubAgent } from 'loopzero-sdk/a2a'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import {
  configureApprovalRegistry,
  getApprovalRegistry,
} from '../../packages/loopzero/src/server/agent/approval-registry.js'
import {
  createDurableApprovalRegistry,
  createFileApprovalStore,
} from '../../packages/loopzero/src/server/agent/approval-store.js'
import { handleAgentApproval } from '../../packages/loopzero/src/server/agent/approve-agent.js'
import {
  makeApprovalResume,
  mountAgent,
} from '../../packages/loopzero/src/server/agent/mount-agent.js'

const QUESTION = 'Which date for the launch?'
const API_KEY = `sk-${'x'.repeat(20)}`

function chunk(delta: object, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

const CHILD = 'You are the scheduling helper.'

function callTool(name: string, id: string, args: object): string {
  const call = {
    index: 0,
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
  return chunk({ role: 'assistant', tool_calls: [call] }, null) + chunk({}, 'tool_calls')
}

/**
 * Asks for one tool, then repeats whatever it returned. The helper's turns call `pick_date`; the
 * parent calls `helper` when told to delegate, and `pick_date` otherwise.
 */
function modelStub(): Server {
  return createServer((req, res) => {
    let raw = ''
    req.on('data', (data: Buffer) => (raw += data.toString()))
    req.on('end', () => {
      const body = JSON.parse(raw) as { messages: { role: string; content: unknown }[] }
      const last = body.messages.at(-1)
      const all = JSON.stringify(body.messages)
      const asked = JSON.stringify(body.messages.filter((m) => m.role === 'user'))
      const first =
        asked.includes('delegate') && !all.includes(CHILD)
          ? callTool('helper', 'call_helper', { input: 'pick the launch date' })
          : callTool('pick_date', 'call_pick', { event: 'launch' })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const reply =
        last?.role === 'tool'
          ? chunk(
              { role: 'assistant', content: `model saw ${JSON.stringify(last.content)}` },
              null,
            ) + chunk({}, 'stop')
          : first
      res.end(`${reply}data: [DONE]\n\n`)
    })
  })
}

const pickDate: CustomTool = {
  name: 'pick_date',
  description: 'Pick a date for an event',
  inputSchema: { type: 'object', properties: { event: { type: 'string' } } },
  resumeSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  handler: (_input, ctx) => {
    if (ctx?.resumeData !== undefined)
      return `date set to ${(ctx.resumeData as { date: string }).date}`
    if (ctx?.suspend === undefined) throw new Error('this run cannot pause a call')
    return ctx.suspend({ question: QUESTION })
  },
}

/** A fresh module value each call: "the app objects are discarded and rebuilt". */
const buildApp = () => ({
  default: defineAgent({
    model: 'openai/stub',
    system: 'plan',
    tools: [
      pickDate,
      SubAgent.create({
        name: 'helper',
        description: 'Schedules events',
        instructions: CHILD,
        tools: [pickDate],
      }),
    ],
  }),
})

const stub = modelStub()
// The SDK keeps sessions under LOOPZERO_HOME, which is the developer's own home unless a test moves it.
const home = mkdtempSync(join(tmpdir(), 'suspended-tool-home-'))
const dirs: string[] = []
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'suspended-tool-'))
  dirs.push(dir)
  return dir
}

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('LOOPZERO_HOME', home)
  vi.stubEnv('OPENAI_API_KEY', API_KEY)
  vi.stubEnv(
    'OPENAI_API_BASE_URL',
    `http://127.0.0.1:${String((stub.address() as AddressInfo).port)}/v1`,
  )
})
afterAll(() => {
  stub.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})
afterEach(() => {
  configureApprovalRegistry(undefined)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const post = (url: string, body: unknown): Request =>
  new Request(`http://x${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

async function suspendThenRestart(
  message = 'plan the launch',
): Promise<{ approvalId: string; wire: string; opts: object }> {
  const approvals = tmp()
  const opts = { agentName: 'chat', csrfMode: 'off' as const, projectRoot: tmp() }
  configureApprovalRegistry(createDurableApprovalRegistry(createFileApprovalStore(approvals)))
  const run = await mountAgent(
    buildApp(),
    post('/api/agents/chat', { message, sessionId: `s-${randomUUID()}` }),
    API_KEY,
    opts,
  )
  const wire = await run.text()
  // The restart: the registry and the app are discarded; only the directories survive.
  configureApprovalRegistry(createDurableApprovalRegistry(createFileApprovalStore(approvals)))
  const pending = (await getApprovalRegistry().store?.list()) ?? []
  expect(pending).toHaveLength(1)
  return { approvalId: pending[0]!.approvalId, wire, opts }
}

async function approve(approvalId: string, body: unknown, opts: object): Promise<Response> {
  const url = `/api/agents/chat/approve/${approvalId}`
  const request = post(url, body)
  return handleAgentApproval(request, url, getApprovalRegistry(), 'off', {
    resume: makeApprovalResume(buildApp(), request, API_KEY, opts),
  })
}

describe('a tool that suspends its call, served', () => {
  it('asks the client with the payload the tool suspended with', async () => {
    const { approvalId, wire } = await suspendThenRestart()

    expect(wire).toContain(`"approvalId":"${approvalId}"`)
    expect(wire).toContain('tool-approval-request')
    expect(wire).toContain(QUESTION)
  })

  it('resumes the tool with the approval payload as its resume data', async () => {
    const { approvalId, opts } = await suspendThenRestart()

    const res = await approve(approvalId, { approved: true, payload: { date: '2027-01-15' } }, opts)

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('date set to 2027-01-15')
    expect(await getApprovalRegistry().store?.get(approvalId)).toBeUndefined()
  })

  it('refuses a payload the resume schema rejects and keeps the approval pending', async () => {
    const { approvalId, opts } = await suspendThenRestart()

    const res = await approve(approvalId, { approved: true, payload: { date: 'soon' } }, opts)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'TOOL_RESUME_DATA_INVALID' } })
    expect(await getApprovalRegistry().store?.get(approvalId)).toBeDefined()
  })

  it('resumes a paused subagent through the same route', async () => {
    const { approvalId, wire, opts } = await suspendThenRestart('delegate the launch date')
    expect(wire).toContain('subagent_deferred_tool_calls')

    const res = await approve(
      approvalId,
      {
        approved: true,
        payload: {
          toolDecisions: [
            { toolUseId: 'call_pick', behavior: 'allow', resumeData: { date: '2027-02-01' } },
          ],
        },
      },
      opts,
    )

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('date set to 2027-02-01')
  })
})
