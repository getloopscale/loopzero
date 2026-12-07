import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { afterAll, describe, expect, it, vi } from 'vitest'

import { startDevServer } from '../../packages/loopzero/src/cli/commands/dev.js'

import { spawnLoopZeroStart } from './helpers/spawn-loopzero-start.js'

/**
 * A daemon is a long-lived task the app runs in the server process, such as a bot holding a
 * WebSocket. `loopzero start` reads `daemons.json` and `loopzero dev` reads `server/daemons/`; both
 * start each daemon and call its stop function on shutdown.
 *
 * The daemon writes marker files, the only evidence that crosses the process boundary without
 * trusting the server's own report. Its interval stands in for an open connection. The manifest is
 * written by hand in the shape `writeDaemonManifest` produces, so the test does not pay for a build.
 */
const REPO = resolve(__dirname, '../..')
const DAEMON_BARREL = resolve(REPO, 'packages/loopzero/src/server/daemon/index.ts')
const ROOT = resolve(__dirname, '..', '.tmp-start-and-dev-run-daemons')

function writeApp(name: string): string {
  const app = join(ROOT, name)
  rmSync(app, { recursive: true, force: true })
  mkdirSync(join(app, 'server', 'routes'), { recursive: true })
  mkdirSync(join(app, 'server', 'daemons'), { recursive: true })
  mkdirSync(join(app, '.loopzero', 'client'), { recursive: true })
  mkdirSync(join(app, 'app'), { recursive: true })
  writeFileSync(join(app, 'app', 'page.tsx'), 'export default function Page() { return null }\n')
  writeFileSync(join(app, 'package.json'), '{ "type": "module" }')
  writeFileSync(join(app, '.loopzero', 'client', 'index.html'), '<!doctype html><div id="root">')
  writeFileSync(join(app, 'loopzero.config.ts'), 'export default {}\n')
  writeFileSync(
    join(app, 'server', 'daemons', 'bot.ts'),
    `import { writeFileSync } from 'node:fs'
import { defineDaemon } from ${JSON.stringify(DAEMON_BARREL)}
export default defineDaemon('bot', {
  start: ({ signal }) => {
    const connection = setInterval(() => {}, 1000)
    writeFileSync(${JSON.stringify(join(app, 'started'))}, 'yes')
    return () => {
      clearInterval(connection)
      writeFileSync(${JSON.stringify(join(app, 'stopped'))}, String(signal.aborted))
    }
  },
})
`,
  )
  writeFileSync(
    join(app, '.loopzero', 'daemons.json'),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      daemons: [{ name: 'bot', filePath: 'server/daemons/bot.ts' }],
    }),
  )
  return app
}

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

describe('loopzero start and loopzero dev run server/daemons', () => {
  afterAll(() => {
    rmSync(ROOT, { recursive: true, force: true })
  })

  it('starts the daemon beside the server and stops it on SIGTERM with exit 0', async () => {
    const app = writeApp('start')
    const server = await spawnLoopZeroStart(app)
    let ended: Awaited<ReturnType<typeof server.stop>> | undefined
    try {
      expect(await waitForFile(join(app, 'started'), 5000), server.output()).toBe(true)
      expect(server.output()).toContain('Daemons: 1 running in-process')
    } finally {
      ended = await server.stop()
    }
    expect(ended.code, server.output()).toBe(0)
    expect(server.output()).toContain('daemons stopped')
    expect(readFileSync(join(app, 'stopped'), 'utf-8')).toBe('true')
  }, 90_000)

  it('loopzero dev starts the daemon and stops it when the server closes', async () => {
    const app = writeApp('dev')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const server = await startDevServer(app, { port: 0 })
    try {
      expect(await waitForFile(join(app, 'started'), 5000)).toBe(true)
      expect(log.mock.calls.flat().join('\n')).toContain('Daemons: 1 running in dev')
    } finally {
      await server.close()
    }
    expect(await waitForFile(join(app, 'stopped'), 5000)).toBe(true)
    log.mockRestore()
  }, 90_000)

  it('loopzero dev --no-daemons leaves the daemon off and says so', async () => {
    const app = writeApp('dev-off')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const server = await startDevServer(app, { port: 0, daemons: false })
    try {
      expect(log.mock.calls.flat().join('\n')).toContain(
        'Daemons: 1 declared, not running in dev (--no-daemons)',
      )
      expect(await waitForFile(join(app, 'started'), 1000)).toBe(false)
    } finally {
      await server.close()
    }
    log.mockRestore()
  }, 90_000)
})
