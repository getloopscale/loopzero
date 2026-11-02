import { describe, expect, it } from 'vitest'

import {
  InvalidPackageNameError,
  KNOWN_PACKAGES,
  runAdd,
  validatePackageInput,
} from '../../packages/loopzero/src/cli/commands/add.js'

/**
 * #1076 — `loopzero --help` and the Plugins page say `loopzero add @getloopscale/loopzero-plugin-payments` installs a
 * plugin. The whitelist held five bundled build targets and the name check refused every scoped
 * name, so the documented command failed.
 */
const FIRST_PARTY_PLUGINS = [
  'plugin-canvas',
  'plugin-copilot',
  'plugin-db-drizzle',
  'plugin-email',
  'plugin-forms',
  'plugin-payments',
  'plugin-realtime',
  'plugin-voice',
]

async function installCall(input: string): Promise<{ cmd: string; args: string[] }> {
  let call: { cmd: string; args: string[] } | undefined
  await runAdd({
    input,
    cwd: '/cwd',
    existsSync: (p: string) => p.endsWith('package-lock.json'),
    spawnPm: async (cmd, args) => {
      call = { cmd, args }
      return { ok: true, code: 0 }
    },
  })
  if (call === undefined) throw new Error(`runAdd(${input}) did not run the package manager`)
  return call
}

describe('loopzero add installs the first-party plugins', () => {
  it.each(FIRST_PARTY_PLUGINS)('installs @getloopscale/loopzero-%s by its scoped name', async (plugin) => {
    expect(await installCall(`@getloopscale/loopzero-${plugin}`)).toEqual({
      cmd: 'npm',
      args: ['install', `@getloopscale/loopzero-${plugin}`],
    })
  })

  it.each(FIRST_PARTY_PLUGINS)('installs @getloopscale/loopzero-%s by its short name', async (plugin) => {
    expect((await installCall(plugin)).args).toEqual(['install', `@getloopscale/loopzero-${plugin}`])
  })

  it('lists every plugin in the whitelist', () => {
    for (const plugin of FIRST_PARTY_PLUGINS) {
      expect(KNOWN_PACKAGES[plugin]?.npm).toBe(`@getloopscale/loopzero-${plugin}`)
    }
  })

  it.each(['@other/plugin-db-drizzle', '@getloopscale/loopzero-../plugin', '@getloopscale/loopzero-Plugin', '@getloopscale/loopzero-'])(
    'still refuses %s',
    (input) => {
      expect(() => validatePackageInput(input)).toThrow(InvalidPackageNameError)
    },
  )
})
