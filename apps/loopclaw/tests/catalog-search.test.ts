import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { readCatalogSearch } from '../src/agent/catalog-search.js'
import { createLoopClawAgent, loopClawAgentOptions } from '../src/agent/create-agent.js'
import { agentOptionsFor } from '../src/control-plane/agent-factory.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import type { TurnAgent } from '../src/control-plane/turn.js'
import { advertisedTools, startModelStub } from './model-stub.js'

const MODEL_ENV = { LOOPCLAW_MODEL: 'openrouter/m', OPENROUTER_API_KEY: 'router-key' }

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** One agent turn against the stub, drained so every request it makes is recorded. */
async function turn(agent: TurnAgent & Partial<AsyncDisposable>, prompt: string): Promise<void> {
  try {
    const run = await agent.send(prompt)
    for await (const _event of run.stream()) {
      // Drained, so the run proceeds.
    }
    await run.wait()
  } finally {
    await agent[Symbol.asyncDispose]?.()
  }
}

function systemText(request: Record<string, unknown> | undefined): string {
  const messages = (request?.messages ?? []) as { role: string; content: unknown }[]
  return messages
    .filter((message) => message.role === 'system')
    .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
    .join('\n')
}

describe('LOOPCLAW_TOOL_SEARCH and LOOPCLAW_SKILL_SEARCH', () => {
  it('reads auto and always, and leaves search off when unset, blank or off', () => {
    expect(readCatalogSearch({})).toEqual({})
    expect(readCatalogSearch({ LOOPCLAW_TOOL_SEARCH: ' ', LOOPCLAW_SKILL_SEARCH: 'off' })).toEqual({})
    expect(readCatalogSearch({ LOOPCLAW_TOOL_SEARCH: 'always', LOOPCLAW_SKILL_SEARCH: 'auto' })).toEqual({
      toolSearch: { mode: 'always' },
      skillSearch: { mode: 'auto' },
    })
  })

  it('refuses any other value, naming the variable', () => {
    for (const variable of ['LOOPCLAW_TOOL_SEARCH', 'LOOPCLAW_SKILL_SEARCH']) {
      let error: unknown
      try {
        readCatalogSearch({ [variable]: 'sometimes' })
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(LoopClawConfigError)
      expect((error as Error).message).toBe(`${variable} must be auto, always or off, not "sometimes"`)
    }
  })

  it('gives every agent built from the environment the search settings', () => {
    const options = agentOptionsFor({ ...MODEL_ENV, LOOPCLAW_TOOL_SEARCH: 'always', LOOPCLAW_SKILL_SEARCH: 'always' })
    expect(options.toolSearch).toEqual({ mode: 'always' })
    expect(options.skills?.search).toEqual({ mode: 'always' })
    const plain = agentOptionsFor(MODEL_ENV)
    expect('toolSearch' in plain).toBe(false)
    expect(plain.skills?.search).toBeUndefined()
  })

  it('with tool search on, sends tool_search in place of a custom tool, and the tool it finds runs', async () => {
    const calls: unknown[] = []
    const marker: CustomTool = {
      name: 'harbor_tide_table',
      description: 'Reads the tide table of a harbor.',
      inputSchema: { type: 'object', properties: { harbor: { type: 'string' } }, required: ['harbor'] },
      handler: (args) => {
        calls.push(args)
        return 'high tide at 06:12'
      },
    }
    const stub = await startModelStub([
      { toolCalls: [{ name: 'tool_search', args: { query: 'tide table' } }] },
      { toolCalls: [{ name: 'harbor_tide_table', args: { harbor: 'Santos' } }] },
      { text: 'done' },
    ])
    cleanups.push(() => stub.close())
    const options = loopClawAgentOptions({ model: { id: 'lmstudio/stub', url: stub.url }, apiKey: 'stub-key', toolSearch: { mode: 'always' } })
    await turn(await createLoopClawAgent({ ...options, tools: [...(options.tools ?? []), marker] }), 'when is high tide in Santos?')

    expect(advertisedTools(stub.requests[0])).toContain('tool_search')
    expect(advertisedTools(stub.requests[0])).not.toContain('harbor_tide_table')
    expect(advertisedTools(stub.requests[1])).toContain('harbor_tide_table')
    expect(calls).toEqual([{ harbor: 'Santos' }])
  })

  it('with skill search on, lists no skill by name and offers skill_search over the workspace skills', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-skill-search-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
    mkdirSync(join(workspace, 'skills', 'quarry-ledger'), { recursive: true })
    writeFileSync(
      join(workspace, 'skills', 'quarry-ledger', 'SKILL.md'),
      '---\nname: quarry-ledger\ndescription: Balances the quarry ledger.\n---\nAdd the debits first.\n',
    )
    const stub = await startModelStub([{ toolCalls: [{ name: 'skill_search', args: { query: 'quarry ledger' } }] }, { text: 'done' }])
    cleanups.push(() => stub.close())
    const model = { id: 'lmstudio/stub', url: stub.url }
    const searched = loopClawAgentOptions({ model, apiKey: 'stub-key', skillsDir: join(workspace, 'skills'), skillSearch: { mode: 'always' } })
    await turn(await createLoopClawAgent(searched), 'balance the quarry ledger')

    expect(advertisedTools(stub.requests[0])).toEqual(expect.arrayContaining(['skill_search', 'skill_read']))
    expect(systemText(stub.requests[0])).not.toContain('Balances the quarry ledger')
    expect(JSON.stringify(stub.requests[1]?.messages)).toContain('quarry-ledger')

    const listed = loopClawAgentOptions({ model, apiKey: 'stub-key', skillsDir: join(workspace, 'skills') })
    await turn(await createLoopClawAgent(listed), 'balance the quarry ledger')
    expect(advertisedTools(stub.requests[2])).not.toContain('skill_search')
    expect(systemText(stub.requests[2])).toContain('Balances the quarry ledger')
  })
})
