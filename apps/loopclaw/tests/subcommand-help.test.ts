import { describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { harness } from './support/cli-harness.js'

/**
 * `--help` after a command prints that command's usage and exits 0 (getloopscale/loopzero#51).
 * Before, `loopclaw onboard --help` reached the strict flag parser as an unknown option and exited 2.
 */
describe('loopclaw <command> --help', () => {
  it('prints the onboard flags and exits 0', async () => {
    const h = harness()

    const code = await runCli(['onboard', '--help'], h.io)

    expect(code).toBe(0)
    expect(h.stdout()).toContain('loopclaw onboard')
    expect(h.stdout()).toContain('--api-key-env <NAME>')
    expect(h.stdout()).toContain('--install-daemon')
    expect(h.stdout()).not.toContain('loopclaw daemon install')
  })

  it('gives each onboard flag a line of its own with what it does', async () => {
    const h = harness()

    await runCli(['onboard', '--help'], h.io)

    const flags = ['--yes', '--model', '--api-key-env', '--port', '--owners', '--workspace', '--force', '--install-daemon', '--operator-pages', '--host-tools']
    const lines = h.stdout().split('\n')
    const described = flags.filter((flag) => {
      const at = lines.findIndex((line) => line.trimStart().startsWith(`${flag} `) || line.trim() === flag)
      if (at === -1) return false
      const rest = lines[at]!.trim().slice(flag.length).replace(/^ <[^>]+>/, '').trim()
      return rest !== '' || (lines[at + 1]?.startsWith('                            ') ?? false)
    })
    expect(described).toEqual(flags)
  })

  it('accepts -h as well', async () => {
    const h = harness()

    const code = await runCli(['update', '-h'], h.io)

    expect(code).toBe(0)
    expect(h.stdout()).toContain('loopclaw update [--channel stable|dev]')
  })

  it('writes nothing to stderr', async () => {
    const h = harness()

    await runCli(['onboard', '--help'], h.io)

    expect(h.stderr()).toBe('')
  })

  it('prints a usage line for every command it answers', async () => {
    const { COMMAND_NAMES } = await import('../src/cli.js')
    const missing: string[] = []
    for (const name of COMMAND_NAMES.filter((n) => !n.startsWith('-'))) {
      const h = harness()
      const code = await runCli([name, '--help'], h.io)
      if (code !== 0 || !h.stdout().includes(`loopclaw ${name}`)) missing.push(name)
    }

    expect(missing).toEqual([])
  })
})
