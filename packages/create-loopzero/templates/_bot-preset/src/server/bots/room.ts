import { z } from 'zod'

import type { RoomEntry, RoomView } from '../../shared/bots.js'
import { isWorking, runBot, wordsOf } from './agent.js'
import { SILENT } from './origin.js'
import { jsonFile } from './store.js'
import { type Bot, readTeam } from './team.js'

/** How much of the room is kept. */
const KEPT = 200

const entrySchema = z.object({
  id: z.string(),
  /** The bot that said it. Absent: the owner. */
  handle: z.string().optional(),
  text: z.string(),
  at: z.string(),
})

/** The one conversation the whole team is in. */
const file = jsonFile<RoomEntry[]>('room.json', z.array(entrySchema), () => [])

const add = (text: string, handle?: string) =>
  file.update((all) => {
    const entry = { id: crypto.randomUUID(), text, at: new Date().toISOString() }
    return [...all, handle === undefined ? entry : { ...entry, handle }].slice(-KEPT)
  })

/** Whom a message is for: the bots named with `@`, or everyone when it names nobody. */
export function calledIn(text: string, bots: readonly Bot[]): readonly Bot[] {
  const on = bots.filter((one) => one.profile.enabled)
  const said = text.toLowerCase()
  const named = on.filter(({ handle, profile }) =>
    [handle, profile.name.toLowerCase()].some((name) => said.includes(`@${name}`)),
  )
  return named.length > 0 ? named : on
}

/** What `handle` has not read yet: everything after the last thing it said. */
export function unreadBy(
  handle: string,
  entries: readonly RoomEntry[],
  nameOf: (handle: string) => string,
): string {
  const last = entries.map((one) => one.handle).lastIndexOf(handle)
  return entries
    .slice(last + 1)
    .map((one) => `${one.handle === undefined ? 'Owner' : nameOf(one.handle)}: ${one.text}`)
    .join('\n\n')
}

/** Say something to the team. The bots answer one after the other, so each reads the ones before. */
export async function sayInRoom(text: string): Promise<void> {
  await add(text)
  const { bots } = await readTeam()
  void answerInTurn(calledIn(text, bots), bots)
}

async function answerInTurn(called: readonly Bot[], bots: readonly Bot[]): Promise<void> {
  const nameOf = (handle: string) =>
    bots.find((one) => one.handle === handle)?.profile.name ?? 'A former teammate'
  for (const bot of called) {
    const news = unreadBy(bot.handle, await file.read(), nameOf)
    const prompt = `This was said in the team room:\n\n${news}\n\nAnswer the room in a few sentences. Do not repeat a teammate. If you have nothing to add, answer only ${SILENT}.`
    const words = wordsOf(await runBot(bot, { kind: 'room', name: 'Team room' }, prompt))
    if (!words.includes(SILENT)) await add(words, bot.handle)
  }
}

export async function roomView(): Promise<RoomView> {
  const { bots } = await readTeam()
  return {
    entries: await file.read(),
    working: bots.filter((one) => isWorking(one.handle)).map((one) => one.handle),
  }
}
