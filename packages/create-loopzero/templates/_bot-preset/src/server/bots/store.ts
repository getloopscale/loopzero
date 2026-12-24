import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { atomicWriteJson, withCwdMutex } from 'loopzero-agents/persistence'
import type { z } from 'zod'

/** Everything the team keeps, in plain files you can open. `.data/` is out of git. */
export const DATA_DIR = resolve(process.env.BOTS_DATA_DIR ?? '.data/bots')

/** One JSON file with a known shape. Changes to it run one at a time. */
export function jsonFile<T>(name: string, schema: z.ZodType<T>, initial: () => T) {
  const path = join(DATA_DIR, name)

  async function read(): Promise<T> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial()
      throw error
    }
    const parsed = schema.safeParse(JSON.parse(text))
    // Starting over would hide the owner's data behind an empty team, so a bad file stops here.
    if (!parsed.success) throw new Error(`${path} is not valid: ${parsed.error.message}`)
    return parsed.data
  }

  /** Save what `change` returns and hand it back. */
  function update(change: (current: T) => T): Promise<T> {
    return withCwdMutex(path, async () => {
      const next = change(await read())
      await atomicWriteJson(path, next)
      return next
    })
  }

  return { read, update }
}
