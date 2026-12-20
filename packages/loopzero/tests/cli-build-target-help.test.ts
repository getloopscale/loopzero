import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { VALID_TARGETS } from '../src/adapters/types.js'

/**
 * getloopscale/loopzero#165: `build --help` and `preview --help` named three deploy targets while the
 * command accepted nine, so a reader concluded the other six were unsupported.
 */
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist/cli/index.js')

describe.each(['build', 'preview'])('loopzero %s --help', (command) => {
  it('lists every target the command accepts', () => {
    if (!existsSync(CLI)) throw new Error('dist/cli/index.js is not built')

    const run = spawnSync(process.execPath, [CLI, command, '--help'], { encoding: 'utf8' })

    expect(run.status).toBe(0)
    const targetLine = run.stdout.split('\n').find((line) => line.includes('--target <target>'))
    expect(targetLine).toBeDefined()
    for (const target of VALID_TARGETS) expect(targetLine).toContain(target)
  })
})
