import { describe, expect, it } from 'vitest'

import { AgentBuilder } from '../../src/bridge/agent-builder.js'
import { defineAgent } from '../../src/bridge/define-agent.js'
import {
  resolveReasoningEffort,
  ThinkingEffortConflictError,
  withoutReasoningEffort,
} from '../../src/bridge/model-selection.js'

describe('resolveReasoningEffort', () => {
  it('keeps the declared effort when no thinking level is set', () => {
    expect(resolveReasoningEffort({ reasoningEffort: 'medium' })).toBe('medium')
    expect(resolveReasoningEffort({})).toBeUndefined()
  })

  it('takes a thinking level as the effort', () => {
    expect(resolveReasoningEffort({ thinking: 'high' })).toBe('high')
  })

  it("asks for no effort with thinking 'off'", () => {
    expect(resolveReasoningEffort({ thinking: 'off' })).toBeUndefined()
  })

  it('yields one effort when both agree', () => {
    expect(resolveReasoningEffort({ thinking: 'high', reasoningEffort: 'high' })).toBe('high')
  })

  it('treats an empty effort as undeclared, as buildModelSelection does', () => {
    expect(resolveReasoningEffort({ thinking: 'high', reasoningEffort: '' })).toBe('high')
    expect(resolveReasoningEffort({ thinking: 'off', reasoningEffort: '' })).toBeUndefined()
  })

  it('refuses two different levels, naming both', () => {
    let error: unknown
    try {
      resolveReasoningEffort({ thinking: 'high', reasoningEffort: 'low' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ThinkingEffortConflictError)
    expect((error as ThinkingEffortConflictError).thinking).toBe('high')
    expect((error as ThinkingEffortConflictError).reasoningEffort).toBe('low')
    expect((error as Error).message).toContain('thinking "high" and reasoningEffort "low" disagree')
  })

  it("refuses thinking 'off' with an effort", () => {
    expect(() => resolveReasoningEffort({ thinking: 'off', reasoningEffort: 'high' })).toThrow(
      ThinkingEffortConflictError,
    )
  })
})

describe('declaring thinking and reasoningEffort on an agent', () => {
  it('fails at build time when the builder declares two different levels', () => {
    const builder = AgentBuilder.create().model('m').thinking('high').reasoningEffort('low')
    expect(() => builder.build()).toThrow(ThinkingEffortConflictError)
  })

  it("fails at definition time for thinking 'off' with an effort", () => {
    expect(() => defineAgent({ model: 'm', thinking: 'off', reasoningEffort: 'high' })).toThrow(
      ThinkingEffortConflictError,
    )
  })

  it('builds when both agree', () => {
    expect(() =>
      AgentBuilder.create().model('m').thinking('low').reasoningEffort('low').build(),
    ).not.toThrow()
  })
})

describe('withoutReasoningEffort', () => {
  it('drops the reasoning param and keeps every other param in order', () => {
    const selection = {
      id: 'm',
      params: [
        { id: 'temperature', value: '0.2' },
        { id: 'thinking', value: 'low' },
        { id: 'top_p', value: '0.9' },
      ],
    }
    expect(withoutReasoningEffort(selection)).toEqual({
      id: 'm',
      params: [
        { id: 'temperature', value: '0.2' },
        { id: 'top_p', value: '0.9' },
      ],
    })
  })
})
