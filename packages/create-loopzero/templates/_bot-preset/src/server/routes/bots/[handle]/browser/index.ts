import { route } from 'loopzero/server/define'
import { z } from 'zod'

import {
  closeBrowser,
  controlBrowser,
  driveBrowser,
  SCREEN_TYPE,
  tryBrowser,
  watchBrowser,
} from '../../../../bots/browser.js'
import { handleParam, refuse, withBot } from '../../../../bots/http.js'
import { changeBot } from '../../../../bots/team.js'

/** The live picture, for the `src` of an image. */
export const GET = route()
  .policy('public')
  .params(handleParam)
  .handler(({ params, request }) =>
    withBot(params.handle, async (bot) => {
      if (bot.browser !== true) return refuse(409, 'This bot has no browser.')
      return new Response(await watchBrowser(bot.handle, request.signal), {
        headers: { 'content-type': SCREEN_TYPE, 'cache-control': 'no-store' },
      })
    }),
  )
  .build()

export const PUT = route()
  .policy('public')
  .params(handleParam)
  .body(z.object({ on: z.boolean() }))
  .handler(({ params, body }) =>
    withBot(params.handle, async (bot) => {
      if (body.on && !(await tryBrowser(bot.handle))) {
        return refuse(
          422,
          'Chromium did not open. Install it with: npx playwright-core install chromium-headless-shell',
        )
      }
      await changeBot(bot.handle, { browser: body.on })
      if (!body.on) await closeBrowser(bot.handle)
      return { ok: true }
    }),
  )
  .build()

/** The owner takes the browser over, or gives it back. */
export const PATCH = route()
  .policy('public')
  .params(handleParam)
  .body(z.object({ control: z.boolean() }))
  .handler(({ params, body }) =>
    controlBrowser(params.handle, body.control)
      ? { ok: true }
      : refuse(409, 'Nobody is watching this browser.'),
  )
  .build()

const share = z.number().min(0).max(1)
const input = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('mouse'),
    action: z.enum(['move', 'down', 'up', 'wheel']),
    x: share,
    y: share,
    deltaY: z.number().optional(),
  }),
  z.object({
    type: z.literal('key'),
    action: z.enum(['down', 'up']),
    key: z.string().max(40),
    code: z.string().max(40),
    ctrl: z.boolean(),
    shift: z.boolean(),
    alt: z.boolean(),
    meta: z.boolean(),
  }),
])

/** What the owner does in the browser while in control. */
export const POST = route()
  .policy('public')
  .params(handleParam)
  .body(input)
  .handler(async ({ params, body }) =>
    (await driveBrowser(params.handle, body))
      ? { ok: true }
      : refuse(409, 'Nobody is watching this browser.'),
  )
  .build()
