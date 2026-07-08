import { route } from 'loopzero/server/define'

export const GET = route()
  .handler(() => ({
    status: 'ok',
    timestamp: Date.now(),
    framework: 'LoopZero',
  }))
  .build()
