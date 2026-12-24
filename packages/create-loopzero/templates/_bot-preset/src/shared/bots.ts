import type { BotFaceLook } from 'loopzero-ui'

/** What the owner writes about a bot. The same fields the Profile tab edits. */
export interface BotProfile {
  name: string
  /** One line: what the bot is for. */
  role: string
  /** How the bot sounds. */
  voice: string
  instructions: string
  face: BotFaceLook
  enabled: boolean
}

/** One thing a bot did while answering: a page it read, a post it published. */
export interface WorkItem {
  id: string
  label: string
  detail?: string
  href?: string
}

export type ChatEntry =
  | { id: string; from: 'person'; text: string; at?: string }
  | {
      id: string
      from: 'bot'
      text: string
      at?: string
      /** The routine that asked for it, when the owner did not. */
      routine?: string
    }
  /** A question from another bot of the team. */
  | { id: string; from: 'teammate'; name: string; text: string; at?: string }
  | { id: string; from: 'work'; summary: string; items: WorkItem[]; at?: string }

/** Something a bot may not do until the owner says yes. */
export interface PendingRequest {
  id: string
  question: string
  /** What it is about, in a few words. */
  subject: string
  /** Exactly what will be done, as Markdown, so the owner approves the thing and not a summary. */
  preview: string
}

export interface RoutineView {
  id: string
  instruction: string
  schedule: string
  timezone?: string
  enabled: boolean
  lastRun?: { state: 'running' | 'done' | 'failed'; at?: string; error?: string }
}

export interface MemoryView {
  id: string
  text: string
  learnedAt: string
}

/** One row of the team list. */
export interface BotRow {
  handle: string
  profile: BotProfile
  /** The ready-made bot it came from, so the gallery can mark it as added. */
  madeFrom?: string
  state: 'idle' | 'working' | 'waiting'
  lastMessage?: string
  lastMessageAt?: string
  unread: number
}

export interface TeamView {
  bots: BotRow[]
  rules: string
  autopilot: boolean
}

/** Everything the open bot shows. */
export interface BotView {
  handle: string
  /** The conversation the server keeps for this bot. */
  sessionId: string
  /** How many of the first entries are the example the app ships with. */
  examples: number
  entries: ChatEntry[]
  requests: PendingRequest[]
  routines: RoutineView[]
  memories: MemoryView[]
}
