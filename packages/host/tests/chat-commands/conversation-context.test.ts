import type { AgentOptions, CustomTool } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { conversationContextOf } from '../../src/chat-commands/index.js'

const tideTable: CustomTool = {
  name: 'tide_table',
  description: 'Tide times of a port.',
  inputSchema: { type: 'object', properties: { port: { type: 'string' } } },
  handler: () => 'high tide 06:10',
}

describe('conversationContextOf', () => {
  it('reads the system prompt and each declared tool with its description and parameters', () => {
    const options: AgentOptions = {
      systemPrompt: 'You are a tide assistant.',
      tools: [tideTable],
      builtinTools: ['shell'],
      withheldBuiltinTools: ['shell'],
    }

    const context = conversationContextOf(options)

    expect(context.systemPrompt).toBe('You are a tide assistant.')
    expect(context.tools).toContainEqual({
      name: 'tide_table',
      description: 'Tide times of a port.',
      parameters: { type: 'object', properties: { port: { type: 'string' } } },
    })
    expect(context.tools.map((tool) => tool.name)).not.toContain('shell')
  })

  it('lists the built-in tools the options turn on by name, after the declared ones', () => {
    const context = conversationContextOf({ tools: [tideTable], builtinTools: ['shell'] })

    const names = context.tools.map((tool) => tool.name)
    expect(names[0]).toBe('tide_table')
    expect(names).toContain('shell')
    expect(context.tools.find((tool) => tool.name === 'shell')).toEqual({ name: 'shell' })
  })

  it('names the configured tool sources it cannot list without running the agent', () => {
    const context = conversationContextOf({
      tools: [],
      mcpServers: { files: { command: 'files-mcp' } },
    })

    expect(context.unlistedToolSources).toContain('mcp')
  })

  it('has no system prompt when the options set none or an empty one', () => {
    expect(conversationContextOf({}).systemPrompt).toBeUndefined()
    expect(conversationContextOf({ systemPrompt: '' }).systemPrompt).toBeUndefined()
  })
})
