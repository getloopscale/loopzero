import { route } from 'loopzero/server/define'

import { disconnectAppsOf } from '../../../bots/apps.js'
import { dropRequests } from '../../../bots/approvals.js'
import { closeBrowser } from '../../../bots/browser.js'
import { deleteConversation } from '../../../bots/conversation.js'
import { handleParam, withBot } from '../../../bots/http.js'
import { forgetEverything } from '../../../bots/memory.js'
import { removeRoutinesOf } from '../../../bots/routines.js'
import { changeBot, profileSchema, removeBot } from '../../../bots/team.js'
import { unlinkTelegram } from '../../../bots/telegram.js'
import { botView } from '../../../bots/views.js'

export const GET = route()
  .policy('public')
  .params(handleParam)
  .handler(({ params }) => withBot(params.handle, botView))
  .build()

export const PUT = route()
  .policy('public')
  .params(handleParam)
  .body(profileSchema)
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) => {
      await changeBot(bot.handle, { profile: body })
      return { ok: true }
    }),
  )
  .build()

export const DELETE = route()
  .policy('public')
  .params(handleParam)
  .handler(({ params }) =>
    withBot(params.handle, async (bot) => {
      // The bot goes first, so nothing starts a turn while the rest is removed.
      await removeBot(bot.handle)
      await unlinkTelegram(bot.handle)
      await removeRoutinesOf(bot.handle)
      await disconnectAppsOf(bot.handle)
      await closeBrowser(bot.handle)
      await dropRequests(bot.sessionId)
      await forgetEverything(bot.handle)
      await deleteConversation(bot.sessionId)
      return { ok: true }
    }),
  )
  .build()
