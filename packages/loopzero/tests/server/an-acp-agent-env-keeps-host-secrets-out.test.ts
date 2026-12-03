import { delimiter } from 'node:path'

import { describe, expect, it } from 'vitest'

import { acpAgentEnv } from '../../src/server/agent/index.js'

describe('acpAgentEnv', () => {
  it('keeps the sandbox allowlist, the locale, LOGNAME, TZ and the XDG directories, and nothing else', () => {
    const env = acpAgentEnv({
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'C.UTF-8',
      USER: 'u',
      LOGNAME: 'u',
      TZ: 'UTC',
      LC_MESSAGES: 'C',
      XDG_CONFIG_HOME: '/home/u/.config',
      XDG_DATA_HOME: '/home/u/.local/share',
      XDG_CACHE_HOME: '/home/u/.cache',
      XDG_STATE_HOME: '/home/u/.local/state',
      OPENROUTER_API_KEY: 'model-key',
      APP_CONTROL_TOKEN: 'bearer',
    })

    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'C.UTF-8',
      USER: 'u',
      LOGNAME: 'u',
      TZ: 'UTC',
      LC_MESSAGES: 'C',
      XDG_CONFIG_HOME: '/home/u/.config',
      XDG_DATA_HOME: '/home/u/.local/share',
      XDG_CACHE_HOME: '/home/u/.cache',
      XDG_STATE_HOME: '/home/u/.local/state',
    })
  })

  it('cuts PATH to its absolute entries, so an empty, "." or relative entry never resolves in the cwd', () => {
    const env = acpAgentEnv({ PATH: ['', '.', 'bin', '/usr/bin', '/opt/bin'].join(delimiter) })

    expect(env.PATH).toBe(['/usr/bin', '/opt/bin'].join(delimiter))
  })

  it('leaves PATH out when no entry is absolute or it is unset', () => {
    expect(acpAgentEnv({ PATH: ['', '.', 'bin'].join(delimiter) })).not.toHaveProperty('PATH')
    expect(acpAgentEnv({ PATH: '' })).not.toHaveProperty('PATH')
    expect(acpAgentEnv({ HOME: '/home/u' })).not.toHaveProperty('PATH')
  })

  it('copies a variable only when it is set', () => {
    expect(acpAgentEnv({})).toEqual({})
  })
})
