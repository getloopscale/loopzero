/**
 * The user level of `.loopzero/` is `userRoot()` from `loopzero-sdk/persistence`: `LOOPZERO_HOME`
 * when set, `~/.loopzero` otherwise. The SDK reads `LOOPZERO.md`, `rules/` and `agents/` from it
 * since 0.16, so the commands of the same level are read from the same directory: with
 * `LOOPZERO_HOME` pointing at a profile, a command in the real home's `.loopzero/commands/` is
 * another level's, and must not appear.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadCustomCommands } from '../../src/config/custom-commands.js'

function commandIn(dir: string, name: string, description: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${name}.md`), `---\ndescription: ${description}\n---\nDo it.\n`)
}

describe('custom commands at the user root', () => {
  it('reads commands/ under userDir and not .loopzero/commands under homeDir', () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-home-'))
    const profile = mkdtempSync(join(tmpdir(), 'cc-profile-'))
    commandIn(join(home, '.loopzero', 'commands'), 'from-home', 'the real home')
    commandIn(join(profile, 'commands'), 'from-profile', 'the profile')

    const { commands } = loadCustomCommands({
      homeDir: home,
      userDir: profile,
      projectTrusted: false,
    })

    expect(commands.map((command) => command.name)).toEqual(['from-profile'])
  })

  it('lets a project command shadow a user one of the same name', () => {
    const profile = mkdtempSync(join(tmpdir(), 'cc-profile-'))
    const projectDir = mkdtempSync(join(tmpdir(), 'cc-project-'))
    commandIn(join(profile, 'commands'), 'review', 'user')
    commandIn(join(projectDir, '.loopzero', 'commands'), 'review', 'project')

    const { commands } = loadCustomCommands({ userDir: profile, projectDir, projectTrusted: true })

    expect(commands.map((command) => [command.name, command.description])).toEqual([
      ['review', 'project'],
    ])
  })
})
