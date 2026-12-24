import { route } from 'loopzero/server/define'

import { handleParam, withBot } from '../../../bots/http.js'
import { changeBot } from '../../../bots/team.js'

/** The owner is looking at this conversation. */
export const POST = route()
  .policy('public')
  .params(handleParam)
  .handler(({ params }) =>
    withBot(params.handle, async (bot) => {
      await changeBot(bot.handle, { readAt: new Date().toISOString() })
      return { ok: true }
    }),
  )
  .build()
