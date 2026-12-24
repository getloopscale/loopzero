import type { BotFaceLook } from 'loopzero-ui/bot-face'
import { z } from 'zod'

import type { BotProfile } from '../../shared/bots.js'
import { findReadyMade, STARTERS, type ReadyMadeBot } from '../../shared/ready-made.js'
import { jsonFile } from './store.js'

/** The look is drawn by the component library, which ignores a value it does not know. */
const faceSchema = z.custom<BotFaceLook>((value) => typeof value === 'object' && value !== null)

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().max(200),
  voice: z.string().max(500),
  instructions: z.string().max(10_000),
  face: faceSchema,
  enabled: z.boolean(),
  model: z.string().trim().max(200).optional(),
})

const botSchema = z.object({
  handle: z.string(),
  /** New for every bot, so a bot added again does not inherit an old conversation. */
  sessionId: z.string(),
  madeFrom: z.string().optional(),
  /** When the owner last had this conversation open. */
  readAt: z.string(),
  /** On: the bot has a browser of its own. */
  browser: z.boolean().optional(),
  profile: profileSchema,
})
export type Bot = z.infer<typeof botSchema>

const teamSchema = z.object({
  bots: z.array(botSchema),
  rules: z.string(),
  /** On: `publish_post` runs without asking. */
  autopilot: z.boolean(),
})
export type Team = z.infer<typeof teamSchema>

export const ORIGINAL_RULES =
  'Say where every number comes from.\nSay so when you do not know something.'

function newBot(handle: string, profile: BotProfile, madeFrom?: string): Bot {
  return {
    handle,
    sessionId: `bot-${crypto.randomUUID()}`,
    ...(madeFrom === undefined ? {} : { madeFrom }),
    readAt: new Date().toISOString(),
    profile,
  }
}

const file = jsonFile<Team>('team.json', teamSchema, () => ({
  // Fixed ids and no reading time: until the first change is saved, every read builds this again.
  bots: STARTERS.map((one) => ({
    handle: one.id,
    sessionId: `bot-${one.id}`,
    madeFrom: one.id,
    readAt: '',
    profile: { ...one.profile, enabled: true },
  })),
  rules: ORIGINAL_RULES,
  autopilot: false,
}))

export const readTeam = file.read

export async function findBot(handle: string): Promise<Bot | undefined> {
  return (await readTeam()).bots.find((one) => one.handle === handle)
}

export async function findBotBySession(sessionId: string): Promise<Bot | undefined> {
  return (await readTeam()).bots.find((one) => one.sessionId === sessionId)
}

/** `Night Owl` is `night-owl`, and `night-owl-2` when that one is taken. */
export function freeHandle(name: string, taken: readonly string[]): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'bot'
  if (!taken.includes(base)) return base
  let count = 2
  while (taken.includes(`${base}-${count}`)) count += 1
  return `${base}-${count}`
}

export async function addBot(profile: BotProfile, madeFrom?: string): Promise<string> {
  let handle = ''
  await file.update((team) => {
    handle = freeHandle(
      profile.name,
      team.bots.map((one) => one.handle),
    )
    return { ...team, bots: [...team.bots, newBot(handle, profile, madeFrom)] }
  })
  return handle
}

export async function changeBot(
  handle: string,
  change: Partial<Pick<Bot, 'profile' | 'readAt' | 'browser'>>,
): Promise<void> {
  await file.update((team) => ({
    ...team,
    bots: team.bots.map((one) => (one.handle === handle ? { ...one, ...change } : one)),
  }))
}

export async function removeBot(handle: string): Promise<void> {
  await file.update((team) => ({
    ...team,
    bots: team.bots.filter((one) => one.handle !== handle),
  }))
}

export async function changeTeam(change: Partial<Pick<Team, 'rules' | 'autopilot'>>) {
  await file.update((team) => ({ ...team, ...change }))
}

/** The example conversation a ready-made bot opens with. */
export function exampleOf(bot: Bot): NonNullable<ReadyMadeBot['example']> {
  return (bot.madeFrom === undefined ? undefined : findReadyMade(bot.madeFrom)?.example) ?? []
}
