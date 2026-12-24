import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { itemParams, refuse } from '../../../../bots/http.js'
import { removeRoutine, runRoutineNow, setRoutineEnabled } from '../../../../bots/routines.js'

const answer = (found: boolean) =>
  found ? { ok: true } : refuse(404, 'This routine was already removed.')

/** Run it now. The run goes on after this answer. */
export const POST = route()
  .policy('public')
  .params(itemParams)
  .handler(async ({ params }) => answer(await runRoutineNow(params.handle, params.id)))
  .build()

export const PATCH = route()
  .policy('public')
  .params(itemParams)
  .body(z.object({ enabled: z.boolean() }))
  .handler(async ({ params, body }) =>
    answer(await setRoutineEnabled(params.handle, params.id, body.enabled)),
  )
  .build()

export const DELETE = route()
  .policy('public')
  .params(itemParams)
  .handler(async ({ params }) => answer(await removeRoutine(params.handle, params.id)))
  .build()
