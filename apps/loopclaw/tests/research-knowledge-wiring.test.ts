import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { knowledgeFile } from '../src/tools/knowledge-settings.js'
import { researchRunLine } from '../src/tools/research-settings.js'
import { notEnforced, runControlTurn, startForTools, stop, tempCwd } from './tool-start-fixtures.js'
import type { ToolStart } from './tool-start-fixtures.js'

const KNOWLEDGE_TOOLS = ['knowledge_complete_commitment', 'knowledge_lookup', 'knowledge_open_commitments', 'knowledge_record_commitment', 'knowledge_record_fact', 'knowledge_timeline']
const RESEARCH_JOB_TOOLS = ['deep_research_cancel', 'deep_research_result', 'deep_research_start', 'deep_research_status']
const SEARCH = { LOOPZERO_SEARCH_API_URL: 'https://search.example/api', LOOPZERO_SEARCH_API_KEY: 'search-key-for-the-wiring-test' }
const notUsed = () => Promise.reject(new Error('not used'))

const cleanups: (() => void)[] = []
const started: ToolStart[] = []
afterEach(async () => {
  for (const start of started.splice(0)) await stop(start)
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A start whose workspace, where `.loopclaw/` lives, is `cwd`. */
async function start(env: Record<string, string>, cwd = tempCwd(cleanups)): Promise<ToolStart> {
  const result = await startForTools({ LOOPCLAW_WORKSPACE: cwd, ...env }, cwd, { detect: notEnforced }, { generateObject: notUsed })
  started.push(result)
  return result
}

function named(tools: readonly CustomTool[], name: string): CustomTool {
  const tool = tools.find((entry) => entry.name === name)
  if (tool === undefined) throw new Error(`no tool ${name}`)
  return tool
}

describe('LOOPCLAW_KNOWLEDGE', () => {
  it('gives a /control agent the six knowledge tools over a 0600 file in the workspace', async () => {
    const cwd = tempCwd(cleanups)
    const result = await start({ LOOPCLAW_KNOWLEDGE: 'on' }, cwd)

    const options = await runControlTurn(result)
    const names = options.tools.map((tool) => tool.name)
    const output = await named(options.tools, 'knowledge_record_fact').handler({ entity: 'Ana', kind: 'person', statement: 'Ana works at Acme.' }, { threadId: 'control-1' })

    expect(KNOWLEDGE_TOOLS.every((name) => names.includes(name))).toBe(true)
    expect(JSON.parse(String(output))).toMatchObject({ ok: true, fact: { source: { kind: 'conversation', conversationId: 'control-1' } } })
    expect(statSync(knowledgeFile(cwd)).mode & 0o777).toBe(0o600)
  })

  it('refuses a value other than on before any runner starts', async () => {
    const result = await start({ LOOPCLAW_KNOWLEDGE: 'yes' })

    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect(result.error?.message).toContain('LOOPCLAW_KNOWLEDGE must be "on" or unset')
    expect(result.builds()).toBe(0)
  })

  it('refuses a knowledge file it cannot read before any runner starts', async () => {
    const cwd = tempCwd(cleanups)
    mkdirSync(dirname(knowledgeFile(cwd)), { recursive: true })
    writeFileSync(knowledgeFile(cwd), '{broken')

    const result = await start({ LOOPCLAW_KNOWLEDGE: 'on' }, cwd)

    expect(result.error?.name).toBe('KnowledgeStoreError')
    expect(result.error?.message).toContain('knowledge.json: not JSON')
    expect(result.builds()).toBe(0)
  })
})

describe('LOOPCLAW_DEEP_RESEARCH', () => {
  it('gives a /control agent deep_research when web search is configured', async () => {
    const result = await start({ LOOPCLAW_DEEP_RESEARCH: 'on', ...SEARCH })

    const options = await runControlTurn(result)

    expect(options.tools.map((tool) => tool.name)).toContain('deep_research')
  })

  it('gives a /control agent the four research job tools, which may report to a configured platform or the inbox', async () => {
    const result = await start({ LOOPCLAW_DEEP_RESEARCH: 'on', ...SEARCH })

    const options = await runControlTurn(result)
    const start_ = named(options.tools, 'deep_research_start')

    expect(RESEARCH_JOB_TOOLS.every((name) => options.tools.some((tool) => tool.name === name))).toBe(true)
    expect(start_.description).toContain('deliver_to_platform')
    const refused = JSON.parse(String(await start_.handler({ question: 'q', deliver_to_platform: 'slack', deliver_to_channel: 'c' }, undefined))) as { error: string; message: string }
    expect(refused.error).toBe('bad_target')
    expect(refused.message).toContain('telegram, line, inbox')
  })

  it('refuses the start when no web search is configured', async () => {
    const result = await start({ LOOPCLAW_DEEP_RESEARCH: 'on' })

    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect((result.error as LoopClawConfigError).variable).toBe('LOOPCLAW_DEEP_RESEARCH')
    expect(result.error?.message).toContain('needs web search')
    expect(result.builds()).toBe(0)
  })

  it('logs a run with its counts and never its question', () => {
    const line = researchRunLine({
      status: 'completed',
      sources: 2,
      usage: { searches: 3, sourcesRead: 4, sourcesFailed: 1, passagesRejected: 0, claimsDropped: 0, elapsedMs: 1200, stoppedBy: [] },
    })

    expect(line).toBe('loopclaw-research: completed 2 sources cited, 3 searches, 4 read, 1 unreadable, 1200 ms')
  })
})
