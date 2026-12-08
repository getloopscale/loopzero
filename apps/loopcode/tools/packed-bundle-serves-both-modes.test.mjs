/**
 * The published package is one file, and that file is both products: the CLI and the ACP agent an
 * editor starts with `lzcode acp` (getloopscale/loopzero#2).
 *
 * ACP used to ship as a second bundle, `dist/acp-entry.mjs`, built with `--packages=external` and
 * left out of `files`: it ran only beside an `npm install` of its dependencies, and the tarball did
 * not carry it at all. These cases build the real bundle, pack the real manifest, unpack the tarball
 * into a directory with no `node_modules` above it, and drive what was unpacked. Nothing here calls
 * a model: the ACP case stops at the `initialize` handshake.
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { clearTimeout, setTimeout } from 'node:timers'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildCli } from './build-cli.mjs'

const app = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))

/**
 * Specifiers the bundle may leave to the installing machine: Node's own, the externals the build
 * declares (`node-pty` is the package's optional dependency; the others are loaded inside a `try`),
 * and the two native accelerators `ws` requires inside a `try`.
 */
const ALLOWED_EXTERNAL =
  /^(node:|node-pty$|better-sqlite3$|proper-lockfile$|readline\/promises$|bufferutil$|utf-8-validate$)/

/** Every module specifier the bundle loads: static imports, literal `import()`, and `__require`. */
function loadedSpecifiers(source) {
  const patterns = [
    /^(?:import|export)\b[^;]*?\bfrom\s*"([^"]+)"/gm,
    /^import\s*"([^"]+)"/gm,
    /\bimport\(\s*"([^"]+)"\s*\)/g,
    /\b__require\(\s*"([^"]+)"\s*\)/g,
  ]
  return new Set(patterns.flatMap((p) => [...source.matchAll(p)].map((m) => m[1])))
}

let work
let unpacked
let packedFiles

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'lzcode-pack-'))
  // The build writes into a copy of the app's manifest and docs, so the pack below reads the real
  // `files` field without touching the checkout's `dist/`.
  const stage = join(work, 'stage')
  mkdirSync(join(stage, 'dist'), { recursive: true })
  for (const file of ['package.json', 'README.md', 'CHANGELOG.md']) {
    cpSync(join(app, file), join(stage, file))
  }
  const built = await buildCli(app, join(stage, 'dist', 'loopcode.mjs'))
  expect(built).toBe(join(stage, 'dist', 'loopcode.mjs'))

  const [report] = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], {
      cwd: stage,
      encoding: 'utf8',
    }),
  )
  packedFiles = report.files.map((f) => f.path).sort()
  unpacked = join(work, 'unpacked')
  mkdirSync(unpacked)
  execFileSync('tar', ['-xzf', join(work, report.filename), '-C', unpacked])
}, 180_000)

afterAll(() => {
  if (work !== undefined) rmSync(work, { recursive: true, force: true })
})

/** The bin both commands point at, inside the unpacked tarball. */
const bin = () => join(unpacked, 'package', 'dist', 'loopcode.mjs')

/** An environment with nothing of the developer's: no home, no credentials, no project config. */
function isolatedEnv() {
  const home = mkdtempSync(join(work, 'home-'))
  return {
    PATH: process.env.PATH,
    HOME: home,
    LOOPCODE_HOME: join(home, '.loopcode'),
    NO_COLOR: '1',
  }
}

describe('the packed tarball', () => {
  it('carries the one bundle both bins point at, and nothing that needs a second build', () => {
    expect(packedFiles).toEqual(['CHANGELOG.md', 'README.md', 'dist/loopcode.mjs', 'package.json'])
    expect(manifest.bin).toEqual({ loopcode: './dist/loopcode.mjs', lzcode: './dist/loopcode.mjs' })
  })

  it('is named lpcode on npm, since npm refused loopcode and lzcode as too close to other packages', () => {
    expect(manifest.name).toBe('lpcode')
  })

  it('leaves no package to resolve at runtime beyond the declared externals', () => {
    const specifiers = loadedSpecifiers(readFileSync(bin(), 'utf8'))
    expect(specifiers.size, 'the scan found the imports of the bundle').toBeGreaterThan(10)
    const unexpected = [...specifiers].filter(
      // `${...}` is code the bundle writes for a sandbox to run, inside a template string.
      (s) => !s.startsWith('.') && !s.includes('${') && !ALLOWED_EXTERNAL.test(s) && !isBuiltin(s),
    )
    expect(unexpected, 'bare imports the tarball does not carry').toEqual([])
  })
})

describe('the unpacked bundle', () => {
  it('prints its version', () => {
    const out = execFileSync(process.execPath, [bin(), '--version'], {
      cwd: unpacked,
      env: isolatedEnv(),
      encoding: 'utf8',
    })
    expect(out.trim()).toBe(`LoopCode ${manifest.version}`)
  })

  it('answers the ACP initialize handshake over stdio with `acp`', async () => {
    const child = spawn(process.execPath, [bin(), 'acp'], {
      cwd: unpacked,
      env: isolatedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    try {
      const reply = firstJsonLine(child.stdout, 60_000, () => stderr)
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`,
      )
      const response = await reply
      expect(response, stderr).toMatchObject({ jsonrpc: '2.0', id: 0 })
      expect(response.error, stderr).toBeUndefined()
      expect(response.result.protocolVersion).toBe(1)
      expect(response.result.agentInfo).toMatchObject({
        name: 'LoopCode',
        version: manifest.version,
      })
    } finally {
      child.kill()
    }
  }, 90_000)
})

function isBuiltin(specifier) {
  return builtinModules.includes(specifier)
}

/** The first line of `stream` that parses as JSON, or a rejection naming what stderr said. */
function firstJsonLine(stream, timeoutMs, stderr) {
  return new Promise((resolve, reject) => {
    let buffered = ''
    const timer = setTimeout(() => {
      reject(new Error(`no JSON-RPC line on stdout within ${timeoutMs} ms; stderr:\n${stderr()}`))
    }, timeoutMs)
    stream.on('data', (chunk) => {
      buffered += String(chunk)
      for (const line of buffered.split('\n').slice(0, -1)) {
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          // ACP owns stdout: any line that is not a JSON-RPC frame breaks the client.
          clearTimeout(timer)
          reject(new Error(`stdout carried a non-JSON line: ${line}`))
          return
        }
        clearTimeout(timer)
        resolve(parsed)
        return
      }
    })
    stream.on('end', () => {
      clearTimeout(timer)
      reject(new Error(`stdout closed before a JSON-RPC line; stderr:\n${stderr()}`))
    })
  })
}
