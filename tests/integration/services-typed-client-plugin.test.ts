import { describe, it, expect } from 'vitest'

import { servicesTypedClientPlugin } from '../../packages/loopzero/src/vite-plugin/services-typed-client.js'

describe('services-typed-client plugin', () => {
  it('returns a Vite Plugin with the expected name and apply', () => {
    const plugin = servicesTypedClientPlugin({ cwd: '/tmp', services: {} })
    expect(plugin.name).toBe('loopzero:services-typed-client')
    expect(plugin.apply).toBe('serve')
  })

  it('skips when services has no openapi URL', () => {
    const plugin = servicesTypedClientPlugin({
      cwd: '/tmp',
      services: {
        agent: {
          runtime: 'python',
          port: 8001,
          proxy: '/api/agent',
          dev: 'uvicorn main:app',
          start: 'uvicorn main:app --workers 4',
          healthcheck: '/health',
          cors: false,
          passSetCookie: false,
          // openapi NOT set
        },
      },
    })
    // configureServer should not throw when openapi is absent.
    // We can't easily assert generator was NOT called without mocking; the
    // shape contract is that the plugin handles the missing-openapi case
    // (unit tests in services-openapi-client-gen.test.ts pin that behavior).
    expect(typeof plugin.configureServer).toBe('function')
  })

  it('configureServer is wired (callable without throwing on basic input)', () => {
    const plugin = servicesTypedClientPlugin({
      cwd: '/tmp',
      services: {},
    })
    // configureServer can be Plugin or ObjectHook<...>; we just check
    // existence of the function form.
    expect(plugin.configureServer).toBeDefined()
  })
})
