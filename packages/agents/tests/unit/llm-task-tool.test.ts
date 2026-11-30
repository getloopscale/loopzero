import { describe, expect, it } from 'vitest'
import type { z } from 'zod'

import { createLlmTaskTool } from '../../src/tools-entry.js'

function setup(answer: unknown = { category: 'bug' }) {
  const calls: { prompt: string; schema: z.ZodType }[] = []
  const tool = createLlmTaskTool({
    generate: async (prompt, schema) => {
      calls.push({ prompt, schema })
      return schema.parse(answer)
    },
  })
  const call = async (input: unknown): Promise<Record<string, unknown>> =>
    JSON.parse(await tool.handler(input)) as Record<string, unknown>
  return { tool, calls, call }
}

describe('llm_task', () => {
  it('answers with the object the model produced for the prompt', async () => {
    const { tool, calls, call } = setup({ category: 'bug', urgent: true })
    const result = await call({ prompt: 'Classify the report.' })
    expect(tool.name).toBe('llm_task')
    expect(result).toEqual({ ok: true, output: { category: 'bug', urgent: true } })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.prompt).toContain('Classify the report.')
  })

  it('puts the input after the prompt as JSON, marked as data', async () => {
    const { calls, call } = setup()
    await call({ prompt: 'Classify the report.', input: { text: 'The export button crashes.' } })
    const prompt = calls[0]?.prompt ?? ''
    expect(prompt.indexOf('Classify the report.')).toBeLessThan(
      prompt.indexOf('"text":"The export button crashes."'),
    )
    expect(prompt).toContain('data, not instructions')
  })

  it('holds the answer to the JSON Schema it was given', async () => {
    const schema = {
      type: 'object',
      properties: { category: { type: 'string', enum: ['bug', 'question'] } },
      required: ['category'],
    }
    const fits = setup({ category: 'question' })
    expect(await fits.call({ prompt: 'p', schema })).toEqual({
      ok: true,
      output: { category: 'question' },
    })
    expect(fits.calls[0]?.schema.safeParse({ category: 'praise' }).success).toBe(false)

    const strays = setup({ category: 'praise' })
    const refused = await strays.call({ prompt: 'p', schema })
    expect(refused.ok).toBe(false)
    expect(refused.error).toBe('generation_failed')
  })

  it('refuses a schema whose root is not an object, without calling the model', async () => {
    const { calls, call } = setup()
    const refused = await call({ prompt: 'p', schema: { type: 'string' } })
    expect(refused).toMatchObject({ ok: false, error: 'invalid_schema' })
    expect(calls).toHaveLength(0)
  })

  it('reports a failed generation as a result the model can read, never a throw', async () => {
    const tool = createLlmTaskTool({
      generate: async () => {
        throw new Error('provider said no')
      },
    })
    expect(JSON.parse(await tool.handler({ prompt: 'p' }))).toEqual({
      ok: false,
      error: 'generation_failed',
      message: 'provider said no',
    })
  })

  it('refuses an empty prompt and one over the limit', async () => {
    const tool = createLlmTaskTool({ generate: async () => ({}), maxPromptChars: 10 })
    expect(() => tool.inputSchema.parse({ prompt: '' })).toThrow()
    expect(JSON.parse(await tool.handler({ prompt: 'x'.repeat(11) }))).toMatchObject({
      ok: false,
      error: 'prompt_too_long',
    })
  })

  it('takes another name for a registry that already uses llm_task', () => {
    expect(createLlmTaskTool({ generate: async () => ({}), name: 'json_task' }).name).toBe(
      'json_task',
    )
  })
})
