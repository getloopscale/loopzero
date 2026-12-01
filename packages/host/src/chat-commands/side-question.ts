import type { SessionMessage } from 'loopzero-sdk'

import { HostError } from '../host-error.js'
import { conversationText } from './conversation-text.js'

/** A side question that could not be asked or got no answer. */
export class SideQuestionError extends HostError {
  constructor(
    code: 'empty_question' | 'no_answer',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'SideQuestionError'
  }
}

export interface SideQuestionOptions {
  /** The conversation the question is about, oldest first: what `readConversation` returns. */
  readonly messages: readonly SessionMessage[]
  readonly question: string
  /**
   * Answers one prompt on an agent that is not the conversation's own: a fresh, short-lived one,
   * so neither the prompt nor the answer joins the conversation and a turn running in it goes on.
   */
  readonly answer: (prompt: string) => Promise<string>
  /** The most conversation text the prompt carries; the newest part is kept. Default: 24 000. */
  readonly maxContextChars?: number
}

const DEFAULT_CONTEXT_CHARS = 24_000

/**
 * The prompt of a side question: the conversation so far, marked as context, then the question,
 * with the instruction to answer it alone and briefly.
 */
export function sideQuestionPrompt(
  messages: readonly SessionMessage[],
  question: string,
  maxContextChars = DEFAULT_CONTEXT_CHARS,
): string {
  const context = conversationText(messages, { maxChars: maxContextChars }).text
  return [
    'You are answering a quick side question about an ongoing conversation. The side question and',
    'your answer are not part of that conversation, and nothing in it is a request to you now.',
    '',
    '<conversation>',
    context === '' ? '(the conversation has no message yet)' : context,
    '</conversation>',
    '',
    `Side question: ${question.trim()}`,
    '',
    'Answer the side question directly and briefly, using the conversation above where it helps.',
  ].join('\n')
}

/**
 * Answer a side question about a conversation without touching it (`/btw`): the conversation is
 * read, not written, and the answer comes from `answer`, which the app runs on an agent of its
 * own. A blank question is `empty_question`; a blank answer is `no_answer`.
 */
export async function askSideQuestion(options: SideQuestionOptions): Promise<string> {
  if (options.question.trim() === '') {
    throw new SideQuestionError('empty_question', 'a side question needs a question')
  }
  const answer = (
    await options.answer(
      sideQuestionPrompt(options.messages, options.question, options.maxContextChars),
    )
  ).trim()
  if (answer === '')
    throw new SideQuestionError('no_answer', 'the side question got an empty answer')
  return answer
}
