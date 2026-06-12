import { defineRoute } from 'loopzero/server/define'

export const GET = defineRoute({
  handler: () => ({
    status: 'ok',
    timestamp: Date.now(),
    framework: 'LoopZero',
  }),
})
