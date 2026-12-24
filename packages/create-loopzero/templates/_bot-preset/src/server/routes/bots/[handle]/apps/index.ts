import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { AppError, connectApp } from '../../../../bots/apps.js'
import { handleParam, refuse, withBot } from '../../../../bots/http.js'

export const POST = route()
  .policy('public')
  .params(handleParam)
  .body(
    z.object({
      name: z.string().trim().min(1).max(60),
      url: z.url({ protocol: /^https?$/ }),
      token: z.string().trim().max(4000),
    }),
  )
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) => {
      try {
        await connectApp(bot.handle, body)
        return { ok: true }
      } catch (error) {
        if (error instanceof AppError) return refuse(422, error.message)
        throw error
      }
    }),
  )
  .build()
