import { createRequire } from 'node:module'
import { resolve } from 'node:path'

import { expect, it } from 'vitest'

// Next reads `next.config.ts` with `require`, and an Express or Fastify app may be CommonJS.
it.each(['agent-store', 'board', 'connect', 'express', 'fastify', 'next', 'team'])(
  'loopzero-%s loads with require',
  (name) => {
    const load = createRequire(resolve(`packages/${name}/package.json`))
    expect(load.resolve(`loopzero-${name}`)).toBe(resolve(`packages/${name}/dist/index.js`))
    expect(Object.keys(load(`loopzero-${name}`) as object)).not.toEqual([])
  },
)
