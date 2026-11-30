import { CalendarClock, FileText, Headset, PenLine, type LucideIcon } from 'lucide-react'

import { AGENT } from '../../shared/agent'

/**
 * Chat UI copy, kept out of the view so the page and components stay declarative. Change the
 * wording here; nothing else needs to move.
 */

/** The model id shown under the composer (from `agents/chat.ts` via `shared/agent.ts`). */
export const MODEL_NAME = AGENT.model

/** The line the welcome screen opens with. */
export const WELCOME_HEADLINE = 'How can I help today?'

export interface Starter {
  id: string
  /** Shown on the card. */
  title: string
  /** The message sent when the card is chosen. Each one is something the agent can answer. */
  prompt: string
  icon: LucideIcon
}

export const STARTERS: Starter[] = [
  {
    id: 'reply',
    title: 'Answer a customer',
    prompt:
      'A customer says their order arrived late and asks for a refund. Write a short, kind reply.',
    icon: Headset,
  },
  {
    id: 'schedule',
    title: 'Plan my week',
    prompt: 'Help me plan this week. Ask what I need to get done, then propose a schedule by day.',
    icon: CalendarClock,
  },
  {
    id: 'summarize',
    title: 'Summarize a text',
    prompt: 'I will paste a text. Summarize it in five bullet points and list any open questions.',
    icon: FileText,
  },
  {
    id: 'write',
    title: 'Write a message',
    prompt: 'Write a short message inviting my team to a 30 minute meeting on Thursday afternoon.',
    icon: PenLine,
  },
]
