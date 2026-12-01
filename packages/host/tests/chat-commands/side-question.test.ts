import { describe, expect, it } from 'vitest'

import {
  askSideQuestion,
  SideQuestionError,
  sideQuestionPrompt,
} from '../../src/chat-commands/index.js'

const conversation = [
  { role: 'user' as const, text: 'We are planning a trip to Lisbon in May.' },
  { role: 'assistant' as const, text: 'Lovely. Shall I look at hotels?' },
]

describe('askSideQuestion', () => {
  it('asks the answerer once, with the conversation as context and the question last', async () => {
    const prompts: string[] = []

    const answer = await askSideQuestion({
      messages: conversation,
      question: 'which city did I mention?',
      answer: async (prompt) => (prompts.push(prompt), '  Lisbon. '),
    })

    expect(answer).toBe('Lisbon.')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('<conversation>\nYou: We are planning a trip to Lisbon in May.')
    expect(prompts[0]).toContain('Side question: which city did I mention?')
    expect(prompts[0]!.indexOf('Side question:')).toBeGreaterThan(
      prompts[0]!.indexOf('</conversation>'),
    )
  })

  it('refuses a blank question without asking anything', async () => {
    let asked = false

    const refusal = await askSideQuestion({
      messages: conversation,
      question: '  ',
      answer: async () => ((asked = true), 'x'),
    }).catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(SideQuestionError)
    expect(refusal).toMatchObject({ code: 'empty_question' })
    expect(asked).toBe(false)
  })

  it('reports a blank answer as no answer', async () => {
    await expect(
      askSideQuestion({ messages: conversation, question: 'q', answer: async () => ' ' }),
    ).rejects.toMatchObject({
      code: 'no_answer',
    })
  })

  it('says so when the conversation has no message yet', () => {
    expect(sideQuestionPrompt([], 'anything?')).toContain('(the conversation has no message yet)')
  })

  it('keeps only the newest part of a long conversation in the prompt', () => {
    const long = Array.from({ length: 50 }, (_, index) => ({
      role: 'user' as const,
      text: `message ${String(index)} ${'y'.repeat(100)}`,
    }))

    const prompt = sideQuestionPrompt(long, 'q', 1000)

    expect(prompt).toContain('message 49')
    expect(prompt).not.toContain('message 0 ')
  })
})
