import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { findReadyMade } from '../../../shared/ready-made.js'
import { refuse } from '../../bots/http.js'
import { addBot, profileSchema } from '../../bots/team.js'
import { teamView } from '../../bots/views.js'

export const GET = route().policy('public').handler(teamView).build()

/** A new bot: one of the ready-made ones by id, or a profile written on screen. */
export const POST = route()
  .policy('public')
  .body(z.union([z.object({ readyMade: z.string() }), z.object({ profile: profileSchema })]))
  .handler(async ({ body }) => {
    if ('profile' in body) return { handle: await addBot(body.profile) }
    const found = findReadyMade(body.readyMade)
    if (found === undefined) return refuse(404, 'There is no ready-made bot with that name.')
    return { handle: await addBot({ ...found.profile, enabled: true }, found.id) }
  })
  .build()
