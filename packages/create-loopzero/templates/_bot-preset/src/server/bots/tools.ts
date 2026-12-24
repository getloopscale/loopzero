import { tool } from 'loopzero/server/define'
import { z } from 'zod'

import { remember } from './memory.js'
import { publishPost } from './posts.js'

export function rememberTool(handle: string) {
  return tool('remember')
    .describe(
      'Keep one lasting fact about the owner, their work or their preferences. Not for the task at hand.',
    )
    .input(z.object({ fact: z.string().trim().min(3).max(300).describe('One short sentence.') }))
    .execute(async ({ fact }) => {
      await remember(handle, fact)
      return 'Remembered.'
    })
    .build()
}

/** Gated in `agent.ts`: the owner sees the whole post and decides, unless autopilot is on. */
export const publishPostTool = tool('publish_post')
  .describe('Publish a finished post. Call it when the owner wants a text published.')
  .input(
    z.object({
      title: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).describe('The whole post, in Markdown, without the title.'),
    }),
  )
  .execute(async ({ title, body }) => `Published at posts/${(await publishPost(title, body)).id}`)
  .build()

export function askTeammateTool(
  names: readonly string[],
  ask: (name: string, question: string) => Promise<string>,
) {
  return tool('ask_teammate')
    .describe(`Ask another bot of the team and wait for its answer. The team: ${names.join(', ')}.`)
    .input(z.object({ name: z.string(), question: z.string().trim().min(1) }))
    .execute(async ({ name, question }) => await ask(name, question))
    .build()
}
