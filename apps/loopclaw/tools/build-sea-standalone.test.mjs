import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { main as buildSea, RUNTIME_DIR_NAME, SERVICE_DIR } from './build-sea.mjs'

/**
 * OC-132: the standalone distribution, built for real and run from an empty directory on a PATH
 * with no `node`. It builds the executable (esbuild, the SEA blob, postject), so it takes about a
 * minute and runs only with LOOPCLAW_STANDALONE_TEST=1, after `pnpm build && pnpm build:web`.
 */
const ENABLED = process.env.LOOPCLAW_STANDALONE_TEST === '1'
/** The developer's own instance listens there; this test must never touch it. */
const RESERVED_PORT = 4331

const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

/** One build for both tests: the executable and runtime/ in a fresh directory. */
let built
function buildOnce() {
  built ??= (async () => {
    const buildDir = mkdtempSync(join(tmpdir(), 'loopclaw-sea-build-'))
    scratch.push(buildDir)
    await buildSea([join(buildDir, 'loopclaw')])
    return buildDir
  })()
  return built
}

/** PATH without any directory that holds a `node` executable. */
function pathWithoutNode() {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '' && !existsSync(join(dir, 'node')))
    .join(delimiter)
}

async function freePort() {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const server = createServer()
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const { port: chosen } = server.address()
        server.close(() => resolve(chosen))
      })
    })
    if (port !== RESERVED_PORT) return port
  }
}

/** Polls the collected output until `pattern` appears; fails naming what never did. */
async function waitForLine(child, output, pattern, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const match = output().match(pattern)
    if (match !== null) return match
    if (child.exitCode !== null) throw new Error(`loopclaw start exited ${child.exitCode}: ${output()}`)
    if (Date.now() > deadline) throw new Error(`no line matching ${pattern} within ${timeoutMs} ms: ${output()}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe.skipIf(!ENABLED)('the standalone distribution', () => {
  it('starts the service from loopclaw and runtime/ alone, with no node on PATH, answers health and status, and stops on SIGINT', { timeout: 300_000 }, async () => {
    // Arrange: build, then copy only the executable and runtime/ into an empty directory.
    const buildDir = await buildOnce()
    const installDir = mkdtempSync(join(tmpdir(), 'loopclaw-sea-install-'))
    scratch.push(installDir)
    cpSync(join(buildDir, 'loopclaw'), join(installDir, 'loopclaw'))
    cpSync(join(buildDir, RUNTIME_DIR_NAME), join(installDir, RUNTIME_DIR_NAME), { recursive: true })
    expect(readdirSync(installDir).sort()).toEqual(['loopclaw', RUNTIME_DIR_NAME])
    const home = join(installDir, 'home')
    const workspace = join(installDir, 'workspace')
    mkdirSync(home)
    mkdirSync(workspace)
    const port = await freePort()
    const path = pathWithoutNode()
    expect(spawnSync('/bin/sh', ['-c', 'command -v node'], { env: { PATH: path } }).status).not.toBe(0)
    const webchatToken = `webchat-token-${randomBytes(16).toString('hex')}`
    const env = {
      PATH: path,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      LOOPCLAW_STATE_DIR: join(home, 'state'),
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_MODEL: 'stub',
      OPENROUTER_API_KEY: `model-key-${randomBytes(8).toString('hex')}`,
      LOOPCLAW_PORT: String(port),
      LOOPCLAW_CONTROL_TOKEN: `control-token-${randomBytes(16).toString('hex')}`,
      LOOPCLAW_WEBCHAT_TOKEN: webchatToken,
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
    }
    const executable = join(installDir, 'loopclaw')

    // Act: `loopclaw start` re-executes itself with runtime/dist/service/main.js.
    const child = spawn(executable, ['start'], { cwd: installDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk.toString()))
    child.stderr.on('data', (chunk) => (output += chunk.toString()))
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
    try {
      await waitForLine(child, () => output, new RegExp(`control plane listening on 127\\.0\\.0\\.1:${port}`), 120_000)
      const health = await fetch(`http://127.0.0.1:${port}/health`)
      const page = await fetch(`http://127.0.0.1:${port}/webchat`)
      const script = await fetch(`http://127.0.0.1:${port}/webchat/assets/app.js`)
      const status = spawnSync(executable, ['status'], { cwd: installDir, env, encoding: 'utf8', timeout: 60_000 })

      // Assert
      expect(health.status).toBe(200)
      expect(page.status).toBe(200)
      expect(script.status).toBe(200)
      expect(status.stdout).toContain(`running: http://127.0.0.1:${port}/health answers`)
      expect(status.status).toBe(0)
    } finally {
      child.kill('SIGINT')
    }
    expect(await exited).toEqual({ code: 0, signal: null })
  })

  it('loads the native addons shipped in runtime/node_modules from the executable, with no node on PATH', { timeout: 300_000 }, async () => {
    const buildDir = await buildOnce()
    const probe = join(buildDir, RUNTIME_DIR_NAME, SERVICE_DIR, 'addon-probe.js')
    writeFileSync(
      probe,
      [
        "import { createRequire } from 'node:module'",
        'const require = createRequire(import.meta.url)',
        "const Database = require('better-sqlite3')",
        "const row = new Database(':memory:').prepare('select 41 + 1 as answer').get()",
        "const pty = require('node-pty')",
        "process.stdout.write(JSON.stringify({ answer: row.answer, spawn: typeof pty.spawn }) + '\\n')",
      ].join('\n'),
    )

    const result = spawnSync(join(buildDir, 'loopclaw'), [probe], { env: { PATH: pathWithoutNode() }, encoding: 'utf8', timeout: 60_000 })

    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({ answer: 42, spawn: 'function' })
  })
})
