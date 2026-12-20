import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'loopzero/client'

import { reportedModel } from './model-label'

function assistant(id: string, model?: string): UIMessage {
  return {
    id,
    role: 'assistant',
    parts: [{ type: 'text', text: 'ok' }],
    ...(model !== undefined ? { metadata: { model } } : {}),
  }
}

const question: UIMessage = { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }

describe('reportedModel', () => {
  it('names the model the latest reply reported', () => {
    const thread = [question, assistant('a-1', 'openai/gpt-4o-mini'), question]
    thread.push(assistant('a-2', 'meta-llama/llama-3.3-70b-instruct:free'))
    expect(reportedModel(thread)).toBe('meta-llama/llama-3.3-70b-instruct:free')
  })

  it('skips a reply that reported no model, such as one stopped before it finished', () => {
    expect(reportedModel([question, assistant('a-1', 'x/model'), assistant('a-2')])).toBe('x/model')
  })

  it('is undefined before any reply reported a model', () => {
    expect(reportedModel([])).toBeUndefined()
    expect(reportedModel([question, assistant('a-1')])).toBeUndefined()
  })
})
