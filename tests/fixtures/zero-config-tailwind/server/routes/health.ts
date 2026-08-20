import { route } from 'loopzero/server'

export const GET = route()
  .policy('public')
  .handler(() => ({ ok: true }))
  .build()
