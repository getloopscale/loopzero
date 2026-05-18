import { defineRoute } from 'loopzero/server'

export const GET = defineRoute({
  handler: () => ({ status: 'ok', at: new Date().toISOString() }),
})
