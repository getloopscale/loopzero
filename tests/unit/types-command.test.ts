import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { typesCommand } from '../../packages/loopzero/src/cli/commands/types.js'

let project: string
let lines: string[]

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'loopzero-types-command-'))
  lines = []
})

afterEach(() => {
  rmSync(project, { recursive: true, force: true })
})

const print = (line: string): void => {
  lines.push(line)
}

describe('loopzero types', () => {
  it('prints every path it wrote and exits 0', async () => {
    mkdirSync(join(project, 'server/routes'), { recursive: true })
    writeFileSync(
      join(project, 'server/routes/users.ts'),
      "export const GET = { policy: 'public' }\n",
    )

    const exitCode = await typesCommand({ cwd: project, print, printError: print })

    expect(exitCode).toBe(0)
    const output = lines.join('\n')
    for (const name of ['client.d.ts', 'actions.d.ts', 'agents.d.ts']) {
      expect(output).toContain(join(project, 'node_modules', '.loopzero', name))
    }
  })

  it('exits 1 and names the cause when the config does not load', async () => {
    writeFileSync(join(project, 'loopzero.config.ts'), "throw new Error('broken config')\n")

    const exitCode = await typesCommand({ cwd: project, print, printError: print })

    expect(exitCode).toBe(1)
    expect(lines.join('\n')).toContain('broken config')
  })
})
