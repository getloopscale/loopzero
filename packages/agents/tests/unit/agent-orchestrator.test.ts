import { describe, it, expect } from 'vitest'
import { ModelCapability } from '../../src/capability/capabilities.js'
import { applyCapabilities } from '../../src/capability/capability.js'
import { ToolboxCapability, type ToolDeclaration } from '../../src/capability/toolbox.js'
import { z } from 'zod'
import {
  delegate,
  DelegationBudgetExceededError,
  DelegationError,
} from '../../src/bridge/agent-orchestrator.js'

// ── Test fixtures ──

class MathTools {
  static readonly tools: ToolDeclaration[] = [
    {
      name: 'add',
      description: 'Add two numbers',
      input: z.object({ a: z.number(), b: z.number() }),
      method: 'add',
    },
  ]
  add(input: { a: number; b: number }): string {
    return String(input.a + input.b)
  }
}

const HelperAgent = {
  name: 'HelperAgent',
  compiled: applyCapabilities([new ModelCapability('test-model')]),
  strategy: 'simple-chat' as const,
}

const TooledHelperAgent = {
  name: 'TooledHelperAgent',
  compiled: applyCapabilities([
    new ModelCapability('test-model'),
    new ToolboxCapability(new MathTools(), { namespace: 'math' }),
  ]),
  strategy: 'simple-chat' as const,
}

// ── Tests ──

describe('Agent Orchestrator — delegate()', () => {
  it('test_delegate_no_api_key', async () => {
    await expect(delegate(HelperAgent, 'hello')).rejects.toThrow(DelegationError)
    await expect(delegate(HelperAgent, 'hello')).rejects.toThrow('No API key')
  })

  it('test_budget_exceeded_error_message', () => {
    const err = new DelegationBudgetExceededError('TestAgent', 1.5, 1.0)
    expect(err.name).toBe('DelegationBudgetExceededError')
    expect(err.agentName).toBe('TestAgent')
    expect(err.actualCost).toBe(1.5)
    expect(err.budgetLimit).toBe(1.0)
    expect(err.message).toContain('exceeded budget')
    expect(err.message).toContain('$1.5000')
    expect(err.message).toContain('$1.0000')
  })

  it('test_delegation_error_wraps_cause', () => {
    const cause = new Error('network down')
    const err = new DelegationError('TestAgent', cause)
    expect(err.name).toBe('DelegationError')
    expect(err.agentName).toBe('TestAgent')
    expect(err.message).toContain('network down')
  })

  it('test_toolbox_capability_compiles_tools_onto_the_agent', () => {
    expect(TooledHelperAgent.compiled.tools.map((t) => t.name)).toEqual(['math_add'])
  })
})
