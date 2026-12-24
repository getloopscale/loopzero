import { GatewayRunner, type MessageEvent } from 'loopzero-gateway'
import { deliverText } from 'loopzero-gateway-agent'
import { TelegramAdapter } from 'loopzero-gateway-telegram'
import { z } from 'zod'

import type { TelegramView } from '../../shared/bots.js'
import { runBot, wordsOf } from './agent.js'
import { jsonFile } from './store.js'
import { findBot } from './team.js'

/** A bot in Telegram: its token from BotFather, and the only person it listens to. */
const linkSchema = z.object({
  token: z.string(),
  /** Empty until the owner knows it. Until then the bot only tells people their own id. */
  ownerId: z.string(),
})
export type TelegramLink = z.infer<typeof linkSchema>

const file = jsonFile<Record<string, TelegramLink>>(
  'telegram.json',
  z.record(z.string(), linkSchema),
  () => ({}),
)

interface Line {
  runner: GatewayRunner
  adapter: TelegramAdapter
}
/** The open lines, by handle. On `globalThis` for the reason the scheduler is: see `routines.ts`. */
const SLOT = Symbol.for('app.bots.telegram')
const shared = globalThis as { [SLOT]?: Map<string, Line> }
const lines = () => (shared[SLOT] ??= new Map())

/** What the bot answers to one message, or `undefined` for a message it leaves alone. */
export async function answerTo(
  handle: string,
  ownerId: string,
  event: MessageEvent,
): Promise<string | undefined> {
  // In a group, everyone would read what the bot tells its owner.
  if (event.channel.type !== 'dm') return undefined
  if (ownerId === '') {
    return `Your Telegram id is ${event.sender.id}. Write it under Connections in the app, and I will answer you here.`
  }
  if (event.sender.id !== ownerId) return undefined
  const bot = await findBot(handle)
  if (bot === undefined) return undefined
  if (event.text.trim() === '') return 'I can only read text here.'
  if (event.text.trim() === '/start') return `${bot.profile.name} here. What do you need?`

  return wordsOf(await runBot(bot, undefined, event.text))
}

async function openLine(handle: string, { token, ownerId }: TelegramLink): Promise<boolean> {
  // Set only for a Bot API server you host yourself; without it, api.telegram.org answers.
  const apiBase = process.env.TELEGRAM_API_BASE
  const adapter = new TelegramAdapter({ token, ...(apiBase ? { apiBase } : {}) })
  const runner = new GatewayRunner({
    adapters: [adapter],
    connectFailure: 'isolate',
    secrets: [token],
    handler: async (event) => {
      const text = await answerTo(handle, ownerId, event)
      if (text !== undefined) await deliverText(adapter, event.channel.id, text)
    },
  })
  const { connected } = await runner.start()
  if (connected.length === 0) return false
  lines().set(handle, { runner, adapter })
  return true
}

async function closeLine(handle: string): Promise<void> {
  const line = lines().get(handle)
  lines().delete(handle)
  await line?.runner.stop()
}

/** Put a bot in Telegram. `false`: Telegram refused the token, and nothing was kept. */
export async function linkTelegram(handle: string, link: TelegramLink): Promise<boolean> {
  // Telegram gives the messages of a token to one reader, so the old line closes first.
  await closeLine(handle)
  if (!(await openLine(handle, link))) {
    const before = (await file.read())[handle]
    if (before !== undefined) await openLine(handle, before)
    return false
  }
  await file.update((all) => ({ ...all, [handle]: link }))
  return true
}

/** Say who the owner is, once the bot has told them their id. */
export async function setTelegramOwner(handle: string, ownerId: string): Promise<boolean> {
  const link = (await file.read())[handle]
  return link !== undefined && (await linkTelegram(handle, { ...link, ownerId }))
}

export async function unlinkTelegram(handle: string): Promise<void> {
  await closeLine(handle)
  await file.update(({ [handle]: _gone, ...rest }) => rest)
}

/** The state of the line, without its token. */
export async function telegramOf(handle: string): Promise<TelegramView | undefined> {
  const link = (await file.read())[handle]
  return link === undefined ? undefined : { ownerId: link.ownerId, open: lines().has(handle) }
}

/** Send the owner what a routine found. `undefined` when it went out, or there is nowhere to send. */
export async function tellOwner(handle: string, text: string): Promise<string | undefined> {
  const ownerId = (await file.read())[handle]?.ownerId ?? ''
  if (ownerId === '') return undefined
  const line = lines().get(handle)
  return line === undefined ? 'telegram_closed' : await deliverText(line.adapter, ownerId, text)
}

export async function startTelegram(): Promise<() => Promise<void>> {
  for (const [handle, link] of Object.entries(await file.read())) {
    // One bot with a bad token must not keep the others, or the app, from starting.
    if (!(await openLine(handle, link))) console.error(`Telegram refused the token of ${handle}.`)
  }
  return async () => {
    await Promise.all([...lines().keys()].map(closeLine))
  }
}
