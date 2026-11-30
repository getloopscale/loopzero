import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent } from '../../src/agent/create-agent.js'
import { createContainer } from '../../src/composition.js'
import { createAgentFactory, createChannelAgentFactory } from '../../src/control-plane/agent-factory.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { createObjectGenerator } from '../../src/workflows/object-generator.js'
import { createWorkflowTools } from '../../src/workflows/workflow-tools.js'

/**
 * AC-004 (B-387, OC-66): the `digest` workflow on a real model, from a `/control` agent built the
 * way the start builds one: `createAgentFactory` with `agentToolOptions(settings, workflow tools)`,
 * the draft agents from `createChannelAgentFactory` over the real request boundary. It runs only with
 * LOOPCLAW_LIVE=1. The text carries a token made at test time, but the token in the answer is not
 * proof on its own (the model could repeat the text): the `digest` tool-call event and the
 * `completed 2/2 steps` line are what tell a workflow run from the model answering alone.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function liveEnv(): Readonly<Record<string, string | undefined>> {
  if (!process.env.LOOPCLAW_MODEL) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  return process.env
}

describe.skipIf(!LIVE)('the digest workflow against a real model', () => {
  it('a real model runs the two-step digest workflow for OC-66', { timeout: 120_000 }, async () => {
    const env = liveEnv()
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-workflows-live-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
    const lines: string[] = []
    const drafts = createContainer({ factory: createChannelAgentFactory(env, createLoopClawAgent) })
    const workflowTools = createWorkflowTools({ withDraftAgent: drafts.withAgent, write: (line) => lines.push(line) })
    const settings = resolveToolSettings({}, workspace, { warn: () => undefined })
    const agent = await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(settings, workflowTools))
    const token = `tok-${randomBytes(6).toString('hex')}`
    const text = [
      `The release code for this quarter is ${token}.`,
      'The team moved the build to a new runner, which halved its duration.',
      'Two flaky tests were fixed and one was deleted.',
    ].join(' ')
    const toolCalls: string[] = []
    let answer = ''
    try {
      const run = await agent.send(
        `Use the digest tool on the following text, then reply with the points it returned, one per line.\n\n${text}`,
      )
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
      }
      const outcome = await run.wait()
      if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify(outcome)}`)
      answer = String((outcome as { result?: unknown }).result ?? '')
    } finally {
      await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
    }
    // Named in every failure, so a model that never called the tool is told apart from a tool that failed.
    const seen = JSON.stringify({ toolCalls, lines, answer })
    expect(toolCalls, seen).toContain('digest')
    expect(lines, seen).toContainEqual(expect.stringMatching(/^loopclaw-workflow: digest wfr-\S+ completed 2\/2 steps$/))
    expect(answer, seen).toContain(token)
  })
})

describe.skipIf(!LIVE)('the triage workflow against a real model', () => {
  it('a real model runs triage, then resumes the suspended run with its run id for OC-66', { timeout: 180_000 }, async () => {
    const env = liveEnv()
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-triage-live-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
    const lines: string[] = []
    const tools = createWorkflowTools({ generateObject: createObjectGenerator(env, workspace), write: (line) => lines.push(line) })
    const settings = resolveToolSettings({}, workspace, { warn: () => undefined })
    const agent = await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(settings, tools))
    const toolCalls: string[] = []
    let answer = ''
    try {
      const run = await agent.send(
        'Use the triage tool on this text: "The export button crashes the app on Safari." Then call triage_resume with the run id it returned and approved true, and reply with the category.',
      )
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
      }
      const outcome = await run.wait()
      if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify({ outcome, toolCalls, lines })}`)
      answer = String((outcome as { result?: unknown }).result ?? '')
    } finally {
      await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
    }
    const seen = JSON.stringify({ toolCalls, lines, answer })
    expect(toolCalls, seen).toEqual(expect.arrayContaining(['triage', 'triage_resume']))
    expect(lines, seen).toContainEqual(expect.stringMatching(/^loopclaw-workflow: triage wfr-\S+ suspended$/))
    expect(answer.toLowerCase(), seen).toContain('bug')
  })
})

describe.skipIf(!LIVE)('the llm_task tool against a real model', () => {
  it('a real model calls llm_task and gets a JSON object held to its schema, for OC-66', { timeout: 180_000, retry: 1 }, async () => {
    const env = liveEnv()
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-llm-task-live-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
    const outputs: unknown[] = []
    const generate = createObjectGenerator(env, workspace)
    const tools = createWorkflowTools({
      generateObject: async (prompt, schema) => {
        const object = await generate(prompt, schema)
        outputs.push(object)
        return object
      },
      write: () => undefined,
    })
    const settings = resolveToolSettings({}, workspace, { warn: () => undefined })
    const agent = await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(settings, tools))
    const toolCalls: string[] = []
    let answer = ''
    try {
      const run = await agent.send(
        'Make exactly one call to the llm_task tool with prompt "Classify the sentiment of the review and name its product.", ' +
          'input {"review": "The Quillfeather kettle stopped heating after two days."} and this schema: ' +
          '{"type":"object","properties":{"sentiment":{"type":"string","enum":["positive","negative"]},"product":{"type":"string"}},"required":["sentiment","product"]}. ' +
          'Then reply with the sentiment and the product it returned.',
      )
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
      }
      const outcome = await run.wait()
      if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify({ outcome, toolCalls })}`)
      answer = String((outcome as { result?: unknown }).result ?? '')
    } finally {
      await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
    }
    const seen = JSON.stringify({ toolCalls, outputs, answer })
    expect(toolCalls, seen).toContain('llm_task')
    expect(outputs, seen).toHaveLength(1)
    expect(outputs[0], seen).toMatchObject({ sentiment: 'negative' })
    expect(String((outputs[0] as { product: string }).product).toLowerCase(), seen).toContain('quillfeather')
    expect(answer.toLowerCase(), seen).toContain('negative')
  })
})
