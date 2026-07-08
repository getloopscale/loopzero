import { route } from 'loopzero/server'

export const GET = route()
  .handler(() => ({ ok: true }))
  .build()
