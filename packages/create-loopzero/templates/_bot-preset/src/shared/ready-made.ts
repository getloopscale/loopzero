import { type BotDepartment, botFaceForDepartment, type BotFaceLook } from 'loopzero-ui/bot-face'

import type { BotProfile, ChatEntry } from './bots'

/** A bot that comes with the app. Edit this list to ship your own. */
export interface ReadyMadeBot {
  id: string
  category: string
  profile: Omit<BotProfile, 'enabled'>
  /** What to ask first, offered while the conversation is empty. */
  ideas: string[]
  /** Shown before the first real message, so a new team does not open on a blank page. */
  example?: ChatEntry[]
}

function readyMade(
  id: string,
  department: BotDepartment,
  profile: Omit<BotProfile, 'enabled' | 'face'> & { face?: BotFaceLook },
  ideas: string[],
  example?: ChatEntry[],
): ReadyMadeBot {
  return {
    id,
    category: department.replace(/^./, (letter) => letter.toUpperCase()),
    profile: { ...profile, face: profile.face ?? botFaceForDepartment(department, id) },
    ideas,
    ...(example === undefined ? {} : { example }),
  }
}

/** The bots a new app opens with. */
export const STARTERS: ReadyMadeBot[] = [
  readyMade(
    'quill',
    'marketing',
    {
      name: 'Quill',
      role: 'Turns findings into posts',
      voice: 'Short and direct, first person',
      instructions:
        'Open with the finding. Link the source when there is one. Never invent a number. When the owner likes a draft, publish it.',
      face: { shape: 'pebble', color: 'teal', hair: 'flame', hairColor: 'blue', item: 'pen' },
    },
    [],
    [
      {
        id: 'example-1',
        from: 'person',
        text: 'Write a short post about why we answer support emails in one business day.',
      },
      {
        id: 'example-2',
        from: 'bot',
        text: 'Here is a draft:\n\n> **One business day**\n>\n> When you write to us, a person answers within one business day. If the fix takes longer, we tell you that on day one, along with what happens next.\n\nTell me what to change, or say "publish it" and I will ask for your approval.',
      },
    ],
  ),
  readyMade(
    'scout',
    'marketing',
    {
      name: 'Scout',
      role: 'Watches the news you care about',
      voice: '',
      instructions:
        'Read the pages the owner names. When none is named, start from https://news.ycombinator.com. Prefer the original announcement over coverage of it. Report at most three items, each with its link and one line on why it matters.',
      face: { shape: 'round', color: 'amber', hair: 'sweep', hairColor: 'pink', item: 'search' },
    },
    [
      'What is new on Hacker News today?',
      'Read https://nodejs.org/en/blog and tell me what matters',
    ],
  ),
  readyMade(
    'gauge',
    'operations',
    {
      name: 'Gauge',
      role: 'Plans the week and keeps the checklist',
      voice: '',
      instructions:
        'Keep the list of what the owner has to do. Remember each task and its date. When asked for the plan, group it by day and say what is late first.',
      face: { shape: 'flower', color: 'amber', eyes: 'glasses', item: 'chart' },
    },
    ['Help me plan this week', 'Remember that I review invoices every Friday'],
  ),
]

/** The gallery: bots the owner can add with one click. */
export const GALLERY: ReadyMadeBot[] = [
  readyMade(
    'patch',
    'engineering',
    {
      name: 'Patch',
      role: 'Turns a bug report into steps to reproduce it',
      voice: '',
      instructions:
        'Ask for what is missing in the report. Answer with numbered steps, what was expected and what happened.',
    },
    ['Turn this report into steps: "the export button does nothing"'],
  ),
  readyMade(
    'changelog',
    'engineering',
    {
      name: 'Notes',
      role: 'Writes release notes people can read',
      voice: 'Plain, no jargon',
      instructions:
        'Say what changed for the person using the product, then how to update. Leave internal changes out.',
    },
    ['Write release notes: faster search, and login no longer fails on Safari'],
  ),
  readyMade(
    'pixel',
    'design',
    {
      name: 'Pixel',
      role: 'Reviews screen copy for clarity',
      voice: '',
      instructions:
        'For each text, say what a first-time reader would not understand and offer one shorter version.',
    },
    ['Review this button label: "Proceed to finalization"'],
  ),
  readyMade(
    'ringer',
    'sales',
    {
      name: 'Ringer',
      role: 'Prepares you for a sales call',
      voice: '',
      instructions:
        'Read the site of the company the owner names. Answer with what they do, who they serve and three questions worth asking.',
    },
    ['Prepare me for a call with the company at https://stripe.com'],
  ),
  readyMade(
    'inbox',
    'support',
    {
      name: 'Inbox',
      role: 'Drafts answers to customers',
      voice: 'Kind and brief',
      instructions:
        'Answer the question first, then the next step. Say so when the owner has to decide something.',
    },
    ['Draft a reply: "My order is a week late and nobody answers me"'],
  ),
  readyMade(
    'tally',
    'finance',
    {
      name: 'Tally',
      role: 'Sorts expenses and writes the monthly summary',
      voice: '',
      instructions:
        'Work only with the numbers the owner gives. Show the sum of each group and point out what looks out of place.',
    },
    ['Group these: lunch 32, taxi 18, hosting 120, lunch 27'],
  ),
]

/** Any bot that comes with the app, by id. */
export function findReadyMade(id: string): ReadyMadeBot | undefined {
  return [...STARTERS, ...GALLERY].find((one) => one.id === id)
}
