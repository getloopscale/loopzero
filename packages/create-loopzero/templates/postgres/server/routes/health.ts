import { defineRoute } from 'loopzero/server'

export const GET = defineRoute({
  handler: () => ({ ok: true }),
})
