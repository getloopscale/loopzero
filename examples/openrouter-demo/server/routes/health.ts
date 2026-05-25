import { defineRoute } from 'loopzero/server'

export const GET = defineRoute({
  handler: () => ({
    ok: true,
    service: 'loopzero-openrouter-demo',
    timestamp: new Date().toISOString(),
  }),
})
