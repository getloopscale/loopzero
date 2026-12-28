/**
 * What `loopzero start` answers and does around a deploy, over a real build and a real process: a
 * chunk of the previous build is a 404 and never the document, and a stop does not wait for a
 * stream a browser keeps open.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startTestServer, type TestServer } from '../../packages/loopzero/src/testing/index.js'

import {
  BUILD_HOOK_TIMEOUT_MS,
  buildLoopZeroPackageOnce,
} from './_helpers/build-loopzero-package.js'

const PACKAGE = resolve(__dirname, '../../packages/loopzero')
// Under the repository, so react and vite resolve from the fixture.
const APP = resolve(__dirname, '..', '.tmp-server-replaced-by-a-deploy')

const FILES: Record<string, string> = {
  'package.json': '{ "type": "module" }',
  'index.html': '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
  'loopzero.config.ts': 'export default { ui: false }\n',
  'app/page.tsx': 'export default function Page() { return null }\n',
  'server/routes/events.ts': `
    import { route } from 'loopzero/server/define'
    export const GET = route()
      .policy('public')
      .handler(
        () =>
          new Response(
            new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(': open\\n\\n')) }),
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      )
      .build()
  `,
}

beforeAll(async () => {
  buildLoopZeroPackageOnce()
  rmSync(APP, { recursive: true, force: true })
  for (const [name, content] of Object.entries(FILES)) {
    mkdirSync(join(APP, name, '..'), { recursive: true })
    writeFileSync(join(APP, name), content)
  }
  mkdirSync(join(APP, 'node_modules'))
  symlinkSync(PACKAGE, join(APP, 'node_modules', 'loopzero'), 'dir')
  await promisify(execFile)(process.execPath, [join(PACKAGE, 'dist/cli/index.js'), 'build'], {
    cwd: APP,
  })
}, BUILD_HOOK_TIMEOUT_MS)

afterAll(() => {
  rmSync(APP, { recursive: true, force: true })
})

describe('a server that replaced an older build', () => {
  let server: TestServer
  beforeAll(async () => {
    server = await startTestServer({ cwd: APP, mode: 'start' })
  }, 60_000)
  afterAll(() => server.close())

  it.each(['/assets/page-OldHash1.js', '/assets/index-OldHash1.css?v=1'])(
    'answers 404 without the document for %s',
    async (path) => {
      const response = await fetch(server.origin + path)

      expect(response.status).toBe(404)
      expect(response.headers.get('content-type')).toContain('text/plain')
      expect(response.headers.get('cache-control')).toBe('no-store')
    },
  )

  it.each(['/setup', '/assets/123', '/users/jane.doe'])(
    'still answers the document for the client route %s',
    async (path) => {
      const response = await fetch(server.origin + path)

      expect(response.status).toBe(200)
      expect(await response.text()).toContain('<div id="root">')
    },
  )
})

describe('stopping a server while a browser holds an event stream', () => {
  it('exits within seconds of SIGTERM, not at the 25 second limit', async () => {
    const server = await startTestServer({ cwd: APP, mode: 'start' })
    const pid = server.pid ?? 0
    try {
      const stream = await fetch(`${server.origin}/api/events`)
      expect(stream.status).toBe(200)
      const ended = stream.text().catch(() => 'cut')

      const stoppedAt = Date.now()
      process.kill(pid, 'SIGTERM')
      await ended

      expect(Date.now() - stoppedAt).toBeLessThan(10_000)
      expect(server.output()).toContain('shutdown complete')
    } finally {
      await server.close()
    }
  }, 60_000)
})
