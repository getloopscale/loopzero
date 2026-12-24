import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { roomView, sayInRoom } from '../bots/room.js'

export const GET = route().policy('public').handler(roomView).build()

/** Say something to the team. The answers arrive after this one. */
export const POST = route()
  .policy('public')
  .body(z.object({ text: z.string().trim().min(1).max(10_000) }))
  .handler(async ({ body }) => {
    await sayInRoom(body.text)
    return { ok: true }
  })
  .build()
