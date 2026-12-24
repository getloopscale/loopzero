import { z } from 'zod'

import { type Bot, findBot } from './team.js'

/** A refusal the screen shows as it is. */
export function refuse(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status })
}

export const handleParam = z.object({ handle: z.string() })
export const itemParams = z.object({ handle: z.string(), id: z.string() })

/** Answer for the bot in the URL, or say it is gone. */
export async function withBot<T>(
  handle: string,
  work: (bot: Bot) => T | Promise<T>,
): Promise<T | Response> {
  const bot = await findBot(handle)
  return bot === undefined ? refuse(404, 'This bot is no longer in the team.') : await work(bot)
}
