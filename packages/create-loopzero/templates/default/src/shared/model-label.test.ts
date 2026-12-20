import { describe, expect, it } from 'vitest'

import { reportedModel, type ReportedReply } from './model-label'

const reply = (model?: string): ReportedReply =>
  model === undefined ? { role: 'assistant' } : { role: 'assistant', metadata: { model } }
const question: ReportedReply = { role: 'user' }

describe('reportedModel', () => {
  it('names the model the latest reply reported', () => {
    const thread = [question, reply('openai/gpt-4o-mini'), question]
    thread.push(reply('meta-llama/llama-3.3-70b-instruct:free'))
    expect(reportedModel(thread)).toBe('meta-llama/llama-3.3-70b-instruct:free')
  })

  it('skips a reply that reported no model, such as one stopped before it finished', () => {
    expect(reportedModel([question, reply('x/model'), reply()])).toBe('x/model')
  })

  it('is undefined before any reply reported a model', () => {
    expect(reportedModel([])).toBeUndefined()
    expect(reportedModel([question, reply()])).toBeUndefined()
  })
})
