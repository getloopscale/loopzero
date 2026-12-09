import { describe, expect, it, vi } from 'vitest'

import {
  signalBlockingLauncher,
  warnWhenSigtermCannotReachThisProcess,
} from '../../packages/loopzero/src/cli/commands/start/sigterm-reach'

/**
 * `loopzero start` says so at startup when SIGTERM cannot reach it (getloopscale/loopzero#43).
 *
 * In a container `docker stop` signals process 1 only. When process 1 is a package manager or a
 * shell, the signal stops there: the job drain never runs and the container is killed when the grace
 * period ends. The argv below are `/proc/1/cmdline` as the app saw it, recorded on 2026-12-09 in
 * `node:22.12-bookworm-slim` (npm 10.9, yarn 1.22.22, pnpm 9.15.0 installed with `npm i -g`). In the
 * same image, with `sh -c 'node app.js'` as process 1, `docker stop -t 10` took 10506 ms and the
 * child never logged SIGTERM; with `node app.js` as process 1 it took 3415 ms and the child did.
 */
const recorded = {
  npmStart: ['npm start'],
  npxExec: ['npm exec probe'],
  yarnStart: ['node', '/opt/yarn-v1.22.22/bin/yarn.js', 'start'],
  pnpmStart: ['node', '/usr/local/bin/pnpm', 'start'],
  shellForm: ['sh', '-c', './node_modules/.bin/probe'],
  dockerInit: ['/sbin/docker-init', '--', 'docker-entrypoint.sh', 'npm', 'start'],
} as const

describe('signalBlockingLauncher', () => {
  it.each([
    ['npm start', recorded.npmStart, 'npm'],
    ['npx', recorded.npxExec, 'npx'],
    ['yarn start', recorded.yarnStart, 'yarn'],
    ['pnpm start', recorded.pnpmStart, 'pnpm'],
    ['a shell-form CMD', recorded.shellForm, 'sh'],
    ['bash as process 1', ['/bin/bash', '-c', 'loopzero start'], 'bash'],
    ['npm by its path', ['/usr/local/bin/npm', 'start'], 'npm'],
    [
      'npm through node',
      ['node', '/usr/local/lib/node_modules/npm/bin/npm-cli.js', 'start'],
      'npm',
    ],
  ])('names %s as process 1 that keeps SIGTERM', (_case, argv, launcher) => {
    expect(signalBlockingLauncher(argv, 19)).toBe(launcher)
  })

  it.each([
    ['docker --init', recorded.dockerInit],
    ['tini', ['/usr/bin/tini', '--', 'npm', 'start']],
    ['dumb-init', ['/usr/bin/dumb-init', '--', 'npm', 'start']],
    ['systemd on a host', ['/usr/lib/systemd/systemd', '--switched-root', '--system']],
    ['init on a host', ['/sbin/init', 'splash']],
  ])('names nothing when process 1 is %s, which forwards signals', (_case, argv) => {
    expect(signalBlockingLauncher(argv, 19)).toBeNull()
  })

  it('names nothing when this process is process 1', () => {
    expect(signalBlockingLauncher(['node', './node_modules/.bin/loopzero', 'start'], 1)).toBeNull()
  })

  it('names nothing when process 1 cannot be read', () => {
    expect(signalBlockingLauncher(null, 19)).toBeNull()
    expect(signalBlockingLauncher([], 19)).toBeNull()
  })
})

describe('warnWhenSigtermCannotReachThisProcess', () => {
  it('warns once, naming the launcher and both ways to fix it', () => {
    const warn = vi.fn()
    warnWhenSigtermCannotReachThisProcess({
      pid: 19,
      readPid1Argv: () => [...recorded.npmStart],
      warn,
    })
    expect(warn).toHaveBeenCalledTimes(1)
    const line = String(warn.mock.calls[0]?.[0])
    expect(line).toContain('SIGTERM')
    expect(line).toContain('process 1 is npm')
    expect(line).toContain('CMD ["./node_modules/.bin/loopzero", "start"]')
    expect(line).toContain('--init')
  })

  it('stays quiet when SIGTERM reaches this process', () => {
    const warn = vi.fn()
    warnWhenSigtermCannotReachThisProcess({
      pid: 1,
      readPid1Argv: () => [...recorded.npmStart],
      warn,
    })
    warnWhenSigtermCannotReachThisProcess({
      pid: 19,
      readPid1Argv: () => [...recorded.dockerInit],
      warn,
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('stays quiet when process 1 cannot be read, as on macOS and Windows', () => {
    const warn = vi.fn()
    expect(() =>
      warnWhenSigtermCannotReachThisProcess({
        pid: 19,
        readPid1Argv: () => {
          throw Object.assign(new Error('ENOENT: /proc/1/cmdline'), { code: 'ENOENT' })
        },
        warn,
      }),
    ).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })
})
