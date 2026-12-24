import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { handleParam, refuse, withBot } from '../../../bots/http.js'
import { linkTelegram, setTelegramOwner, unlinkTelegram } from '../../../bots/telegram.js'

const ownerId = z.string().trim().regex(/^\d*$/, 'A Telegram id has only digits.')

export const PUT = route()
  .policy('public')
  .params(handleParam)
  .body(z.object({ token: z.string().trim().min(1).max(200), ownerId }))
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) =>
      (await linkTelegram(bot.handle, body))
        ? { ok: true }
        : refuse(422, 'Telegram did not accept this token.'),
    ),
  )
  .build()

export const PATCH = route()
  .policy('public')
  .params(handleParam)
  .body(z.object({ ownerId }))
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) =>
      (await setTelegramOwner(bot.handle, body.ownerId))
        ? { ok: true }
        : refuse(422, 'Telegram did not answer. Try again in a moment.'),
    ),
  )
  .build()

export const DELETE = route()
  .policy('public')
  .params(handleParam)
  .handler(({ params }) =>
    withBot(params.handle, async (bot) => {
      await unlinkTelegram(bot.handle)
      return { ok: true }
    }),
  )
  .build()
