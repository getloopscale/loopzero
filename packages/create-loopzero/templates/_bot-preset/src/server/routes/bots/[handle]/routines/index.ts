import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { handleParam, withBot } from '../../../../bots/http.js'
import { addRoutine } from '../../../../bots/routines.js'

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly') }),
  z.object({ kind: z.enum(['daily', 'weekdays']), time }),
  z.object({ kind: z.literal('weekly'), weekday: z.number().int().min(0).max(6), time }),
])

export const POST = route()
  .policy('public')
  .params(handleParam)
  .body(
    z.object({
      instruction: z.string().trim().min(1).max(4000),
      schedule,
      timezone: z.string().min(1),
    }),
  )
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) => {
      await addRoutine(bot.handle, body)
      return { ok: true }
    }),
  )
  .build()
