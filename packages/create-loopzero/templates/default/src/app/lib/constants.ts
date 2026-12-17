import { AGENT } from '../../shared/agent'

/**
 * Chat UI copy, kept out of the view so the page and components stay declarative. Change the
 * wording here; nothing else needs to move.
 */

/** The model id shown in the message box and while a reply starts (from `agents/chat.ts` via `shared/agent.ts`). */
export const MODEL_NAME = AGENT.model

/** The line the welcome screen opens with. */
export const WELCOME_HEADLINE = 'Ready when you are.'

export interface Starter {
  id: string
  /** Shown in the list of suggestions. */
  title: string
  /** The message sent when the suggestion is chosen. Each one is something the agent can answer. */
  prompt: string
}

export const STARTERS: Starter[] = [
  {
    id: 'reply',
    title: 'Answer a customer',
    prompt:
      'A customer says their order arrived late and asks for a refund. Write a short, kind reply.',
  },
  {
    id: 'schedule',
    title: 'Plan my week',
    prompt: 'Help me plan this week. Ask what I need to get done, then propose a schedule by day.',
  },
  {
    id: 'summarize',
    title: 'Summarize a text',
    prompt: 'I will paste a text. Summarize it in five bullet points and list any open questions.',
  },
  {
    id: 'write',
    title: 'Write a message',
    prompt: 'Write a short message inviting my team to a 30 minute meeting on Thursday afternoon.',
  },
]
