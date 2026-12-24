import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { changeTeam } from '../bots/team.js'

export const PATCH = route()
  .policy('public')
  .body(z.object({ rules: z.string().max(10_000).optional(), autopilot: z.boolean().optional() }))
  .handler(async ({ body }) => {
    await changeTeam(body)
    return { ok: true }
  })
  .build()
