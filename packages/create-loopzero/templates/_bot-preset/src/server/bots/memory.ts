import { z } from 'zod'

import type { MemoryView } from '../../shared/bots.js'
import { jsonFile } from './store.js'

const memorySchema = z.object({ id: z.string(), text: z.string(), learnedAt: z.string() })

/** What each bot knows, by handle. The owner reads, corrects and deletes it in the Profile tab. */
const file = jsonFile<Record<string, MemoryView[]>>(
  'memories.json',
  z.record(z.string(), z.array(memorySchema)),
  () => ({}),
)

export async function memoriesOf(handle: string): Promise<MemoryView[]> {
  return (await file.read())[handle] ?? []
}

export async function remember(handle: string, text: string): Promise<void> {
  await file.update((all) => {
    const known = all[handle] ?? []
    if (known.some((one) => one.text === text)) return all
    const added = { id: crypto.randomUUID(), text, learnedAt: new Date().toISOString() }
    return { ...all, [handle]: [...known, added] }
  })
}

export async function correct(handle: string, id: string, text: string): Promise<void> {
  await file.update((all) => ({
    ...all,
    [handle]: (all[handle] ?? []).map((one) => (one.id === id ? { ...one, text } : one)),
  }))
}

export async function forget(handle: string, id: string): Promise<void> {
  await file.update((all) => ({
    ...all,
    [handle]: (all[handle] ?? []).filter((one) => one.id !== id),
  }))
}

export async function forgetEverything(handle: string): Promise<void> {
  await file.update(({ [handle]: _gone, ...rest }) => rest)
}
