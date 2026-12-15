import { NextRequest } from 'next/server.js'
import { expect, it } from 'vitest'

import {
  callerOf,
  describeAgentsInAHost,
  PREFIX,
  PROJECT_ROOT,
  type Host,
} from '../../loopzero/tests/helpers/agents-in-a-host.js'
import { loopzeroRoutes, type LoopZeroRoutes, withLoopZero } from '../src/index.js'

/** Calls the exported method as Next's router does, with the request type Next passes. */
function start(): Promise<Host> {
  const routes = loopzeroRoutes({
    projectRoot: PROJECT_ROOT,
    prefix: PREFIX,
    subject: (request) => callerOf(request.headers.get('x-user')),
  })
  return Promise.resolve({
    ask: (path, init) =>
      routes[(init?.method ?? 'GET') as keyof LoopZeroRoutes](
        new NextRequest(
          `http://app.test${path}`,
          init as ConstructorParameters<typeof NextRequest>[1],
        ),
      ),
    close: () => Promise.resolve(),
  })
}

describeAgentsInAHost('next', start)

it('adds to the configuration it is given', () => {
  const config = withLoopZero({
    reactStrictMode: true,
    serverExternalPackages: ['sharp', 'loopzero'],
    outputFileTracingIncludes: { '/**': ['./prompts/*'] },
  })
  expect(config).toEqual({
    reactStrictMode: true,
    serverExternalPackages: [
      'sharp',
      'loopzero',
      'loopzero-agents',
      'loopzero-sdk',
      'loopzero-sdk-tools',
    ],
    outputFileTracingIncludes: { '/**': ['./prompts/*', './agents/**/*'] },
  })
})

it('takes a configuration that sets none of the options it adds', () => {
  expect(withLoopZero({ output: 'standalone' })).toMatchObject({
    output: 'standalone',
    outputFileTracingIncludes: { '/**': ['./agents/**/*'] },
  })
})
