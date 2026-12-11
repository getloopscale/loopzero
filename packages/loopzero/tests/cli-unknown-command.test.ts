import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * getloopscale/loopzero#63: `loopzero auth`, a command the CLI does not have, printed nothing and
 * exited 0, so a newcomer following an old hint could not tell the command did nothing.
 */
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist/cli/index.js')

describe('an unknown subcommand', () => {
  it('fails with a message that names it and points to --help', () => {
    if (!existsSync(CLI)) throw new Error('dist/cli/index.js is not built')

    const run = spawnSync(process.execPath, [CLI, 'auth', 'login'], { encoding: 'utf8' })

    expect(run.status).toBe(1)
    expect(run.stderr).toMatch(/unknown command "auth login"/i)
    expect(run.stderr).toContain('loopzero --help')
  })

  it('still runs a known one', () => {
    const run = spawnSync(process.execPath, [CLI, '--version'], { encoding: 'utf8' })

    expect(run.status).toBe(0)
  })
})
