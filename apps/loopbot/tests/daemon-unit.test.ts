import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { systemdUnit } from '@getloopscale/loopzero-host/service'
import { describe, expect, it } from 'vitest'

import { daemonInstall, definitionPath } from '../src/daemon.js'
import { harness, systemctl } from './support/daemon-harness.js'

const unitPath = (label: string, home: string): string => definitionPath('linux', label, home)

describe('loopbot daemon unit file', () => {
  it('writes the unit with the mode the umask allows, also when it puts the previous unit back', async () => {
    const old = process.umask(0o077)
    try {
      const h = harness({ answers: { 'systemctl restart': [{}, { code: 1, stderr: 'Job failed' }] } })
      expect(await daemonInstall(h.io, h.runner)).toBe(0)
      const path = unitPath('loopbot', h.home)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(await daemonInstall({ ...h.io, nodePath: '/opt/other/node' }, h.runner)).toBe(1)
      expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally {
      process.umask(old)
    }
  })

  it('daemon refuses a missing built entry and writes no unit', async () => {
    const h = harness()
    rmSync(h.io.entry)
    expect(await daemonInstall(h.io, h.runner)).toBe(1)
    expect(h.stderr()).toContain(h.io.entry)
    expect(h.stderr()).toContain('build LoopBot first')
    expect(existsSync(unitPath('loopbot', h.home))).toBe(false)
    expect(h.calls).toEqual([])
  })

  it('a reinstall that systemctl refuses puts the previous unit back', async () => {
    const h = harness({ answers: { 'systemctl restart': [{}, { code: 1, stderr: 'Job failed' }] } })
    expect(await daemonInstall(h.io, h.runner)).toBe(0)
    const previous = readFileSync(unitPath('loopbot', h.home), 'utf8')

    const moved = { ...h.io, nodePath: '/opt/other/node' }
    expect(await daemonInstall(moved, h.runner)).toBe(1)
    expect(h.stderr()).toContain('Job failed')
    expect(readFileSync(unitPath('loopbot', h.home), 'utf8')).toBe(previous)
    expect(systemctl(h).at(-1)).toBe('--user daemon-reload')
  })

  it('a profiled unit works in the profile workspace when the file names none', async () => {
    const h = harness({ env: { LOOPBOT_PROFILE: 'a' }, workspace: false })
    expect(await daemonInstall(h.io, h.runner)).toBe(0)
    const unit = readFileSync(unitPath('loopbot-a', h.home), 'utf8')
    expect(unit).toMatch(new RegExp(`^WorkingDirectory=${join(h.home, '.loopzero', 'profiles', 'a', 'workspace')}$`, 'm'))
  })

  it('Environment and WorkingDirectory keep a literal $ and WorkingDirectory is never quoted', () => {
    const unit = systemdUnit({ label: 'loopbot', command: '/n', args: ['/e'], env: { LOOPBOT_CONFIG: '/c/$x b.env' }, workingDirectory: '/home/a b/100%' })
    // systemd.exec(5): Environment= expands no variable and WorkingDirectory= removes no quotes.
    expect(unit).toContain('Environment="LOOPBOT_CONFIG=/c/$x b.env"')
    expect(unit).toMatch(/^WorkingDirectory=\/home\/a b\/100%%$/m)
  })

  it('a value holding a line break is refused, since it would end the directive', () => {
    const base = { label: 'loopbot', command: '/n', args: ['/e'], env: { LOOPBOT_CONFIG: '/c' }, workingDirectory: '/w' }
    for (const bad of [{ command: '/n\nExecStartPre=/x' }, { env: { LOOPBOT_CONFIG: '/c\r.env' } }, { workingDirectory: '/w\n' }]) {
      expect(() => systemdUnit({ ...base, ...bad })).toThrow(/line break/)
    }
  })
})
