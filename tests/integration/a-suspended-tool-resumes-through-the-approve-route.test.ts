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
  return callTools([{ name, id, args }])
}

function callTools(calls: readonly { name: string; id: string; args: object }[]): string {
  const parts = calls.map((c, index) => ({
    index,
    id: c.id,
    type: 'function',
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  }))
  return chunk({ role: 'assistant', tool_calls: parts }, null) + chunk({}, 'tool_calls')
}

/** What the model calls first: two dates when told to, the helper when told to delegate. */
function firstCall(asked: string, all: string): string {
  if (asked.includes('twice')) {
    return callTools([
      { name: 'pick_date', id: 'call_launch', args: { event: 'launch' } },
      { name: 'pick_date', id: 'call_review', args: { event: 'review' } },
    ])
  }
  if (asked.includes('delegate') && !all.includes(CHILD)) {
    return callTool('helper', 'call_helper', { input: 'pick the launch date' })
  }
  return callTool('pick_date', 'call_pick', { event: 'launch' })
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
      const first = firstCall(asked, all)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const results = body.messages.filter((m) => m.role === 'tool').map((m) => m.content)
      const reply =
        last?.role === 'tool'
          ? chunk({ role: 'assistant', content: `model saw ${JSON.stringify(results)}` }, null) +
            chunk({}, 'stop')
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
  paused = 1,
): Promise<{ approvalId: string; approvalIds: string[]; wire: string; opts: object }> {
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
  expect(pending).toHaveLength(paused)
  const approvalIds = pending.map((p) => p.approvalId)
  return { approvalId: approvalIds[0]!, approvalIds, wire, opts }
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

  it('keeps the approval pending when it is approved with no payload', async () => {
    const { approvalId, opts } = await suspendThenRestart()

    const res = await approve(approvalId, { approved: true }, opts)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'TOOL_RESUME_DATA_INVALID' } })
    expect(await getApprovalRegistry().store?.get(approvalId)).toBeDefined()
  })

  it("keeps a paused subagent's approval pending when its child's resume data is invalid", async () => {
    const { approvalId, opts } = await suspendThenRestart('delegate the launch date')

    const res = await approve(
      approvalId,
      {
        approved: true,
        payload: {
          toolDecisions: [
            { toolUseId: 'call_pick', behavior: 'allow', resumeData: { date: 'soon' } },
          ],
        },
      },
      opts,
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'TOOL_RESUME_DATA_INVALID' } })
    expect(await getApprovalRegistry().store?.get(approvalId)).toBeDefined()
  })

  it('waits for every paused call of the turn, then resumes them together', async () => {
    const { approvalIds, opts } = await suspendThenRestart('pick both dates twice', 2)
    const [first, second] = approvalIds as [string, string]

    const waiting = await approve(first, { approved: true, payload: { date: '2027-01-15' } }, opts)
    expect(waiting.status).toBe(202)
    expect(await waiting.json()).toEqual({ status: 'waiting', pending: [second] })
    const listed = (await getApprovalRegistry().store?.list()) ?? []
    const byId = (a: string, b: string) => a.localeCompare(b)
    expect(listed.map((r) => r.approvalId).sort(byId)).toEqual([...approvalIds].sort(byId))

    const done = await approve(second, { approved: true, payload: { date: '2027-02-01' } }, opts)

    expect(done.status).toBe(200)
    const wire = await done.text()
    expect(wire).toContain('date set to 2027-01-15')
    expect(wire).toContain('date set to 2027-02-01')
    expect(await getApprovalRegistry().store?.list()).toEqual([])
  })

  it('takes new answers for every call after a bad one makes the resume fail', async () => {
    const { approvalIds, opts } = await suspendThenRestart('pick both dates twice', 2)
    const [first, second] = approvalIds as [string, string]
    await approve(first, { approved: true }, opts)
    const refused = await approve(second, { approved: true, payload: { date: '2027-02-01' } }, opts)
    expect(refused.status).toBe(400)

    const waiting = await approve(first, { approved: true, payload: { date: '2027-01-15' } }, opts)
    const done = await approve(second, { approved: true, payload: { date: '2027-02-01' } }, opts)

    expect(waiting.status).toBe(202)
    expect(done.status).toBe(200)
    const wire = await done.text()
    expect(wire).toContain('date set to 2027-01-15')
    expect(wire).toContain('date set to 2027-02-01')
  })

  it('drops the approvals of a turn that a new message abandons', async () => {
    const opts = { agentName: 'chat', csrfMode: 'off' as const, projectRoot: tmp() }
    configureApprovalRegistry(createDurableApprovalRegistry(createFileApprovalStore(tmp())))
    const sessionId = `s-${randomUUID()}`
    const ask = async () =>
      (
        await mountAgent(
          buildApp(),
          post('/api/agents/chat', { message: 'plan the launch', sessionId }),
          API_KEY,
          opts,
        )
      ).text()
    await ask()
    const abandoned = ((await getApprovalRegistry().store?.list()) ?? []).map((r) => r.approvalId)

    await ask()

    const pending = (await getApprovalRegistry().store?.list()) ?? []
    expect(abandoned).toHaveLength(1)
    expect(pending).toHaveLength(1)
    expect(pending[0]?.approvalId).not.toBe(abandoned[0])
  })
})
