import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DATA_DIR } from './store.js'

const POSTS = join(DATA_DIR, 'posts')
const POST_ID = /^[a-z0-9-]{1,80}$/

/**
 * Where an approved post goes: a file. Replace the body of this function with a call to your blog,
 * your newsletter or your chat, and the approval in front of it stays.
 */
export async function publishPost(title: string, body: string): Promise<{ id: string }> {
  const slug = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  const id = `${slug || 'post'}-${Date.now().toString(36)}`
  await mkdir(POSTS, { recursive: true })
  await writeFile(join(POSTS, `${id}.md`), `# ${title}\n\n${body}\n`, 'utf8')
  return { id }
}

/** The text of a published post, or `undefined`. The id comes from a URL, so it is checked first. */
export async function readPost(id: string): Promise<string | undefined> {
  if (!POST_ID.test(id)) return undefined
  try {
    return await readFile(join(POSTS, `${id}.md`), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
