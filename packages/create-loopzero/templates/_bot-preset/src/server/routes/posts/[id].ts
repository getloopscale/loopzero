import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { refuse } from '../../bots/http.js'
import { readPost } from '../../bots/posts.js'

/** A published post, as the Markdown file it is. */
export const GET = route()
  .policy('public')
  .params(z.object({ id: z.string() }))
  .handler(async ({ params }) => {
    const text = await readPost(params.id)
    if (text === undefined) return refuse(404, 'There is no post here.')
    // Plain text, so nothing a bot wrote can run as a page of this app.
    return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
  })
  .build()
