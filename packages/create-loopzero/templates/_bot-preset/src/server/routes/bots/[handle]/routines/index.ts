import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { handleParam, withBot } from '../../../../bots/http.js'
import { addHook, addRoutine } from '../../../../bots/routines.js'

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly') }),
  z.object({ kind: z.enum(['daily', 'weekdays']), time }),
  z.object({ kind: z.literal('weekly'), weekday: z.number().int().min(0).max(6), time }),
])
const instruction = z.string().trim().min(1).max(4000)

export const POST = route()
  .policy('public')
  .params(handleParam)
  .body(
    // With no schedule, the routine gets a link that starts it.
    z.union([
      z.object({ instruction, schedule, timezone: z.string().min(1) }),
      z.object({ instruction }),
    ]),
  )
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) => {
      if ('schedule' in body) await addRoutine(bot.handle, body)
      else await addHook(bot.handle, body.instruction)
      return { ok: true }
    }),
  )
  .build()
