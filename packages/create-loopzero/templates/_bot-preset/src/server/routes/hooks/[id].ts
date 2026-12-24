import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { refuse } from '../../bots/http.js'
import { callHook } from '../../bots/routines.js'

/**
 * Where another program starts a routine: a deploy, a form, an alert. The address is the secret, so
 * whoever has it can start the routine and nothing else.
 */
export const POST = route()
  .policy('public')
  // The callers are other programs, which do not send the header the screen does.
  .csrf(false)
  .params(z.object({ id: z.string() }))
  .handler(async ({ params, request }) =>
    (await callHook(params.id, await request.text()))
      ? Response.json({ ok: true }, { status: 202 })
      : refuse(404, 'No routine is waiting at this address.'),
  )
  .build()
