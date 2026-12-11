import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Opens an in-memory database with the better-sqlite3 each package here installs, in a child
 * process, on the Node that runs this suite. CI runs it on the engines floor, 22.12.
 *
 * better-sqlite3 13 ships prebuilt binaries compiled for N-API 10, and Node 22.12 implements N-API 9.
 * Node 22.12 does not reject that addon with an error: the first `new Database()` dies with SIGSEGV.
 * In vitest that killed the fork running the test file, and the only output was "Worker exited
 * unexpectedly" (getloopscale/loopzero-sdk#17 has the same crash in the SDK). The child process keeps
 * this test readable: loading the addon in-process would kill the worker running it the same way.
 *
 * The lockfile case covers what a child process cannot see. A workspace package that declares no
 * better-sqlite3 still gets one through the optional peer of loopzero-sdk or db0, and pnpm resolved
 * that peer to the newest major it knew. The root `pnpm.overrides` entry is what keeps those on 12.
 */

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(__dirname, '../..')

// The first better-sqlite3 major whose prebuilt binaries need N-API 10. Raise it when the engines
// floor moves to a Node that has N-API 10 (22.14 or later).
const FIRST_MAJOR_NEEDING_NAPI_10 = 13

const CONSUMERS = ['.', 'packages/agents', 'packages/loopzero', 'apps/loopclaw']

const OPEN_IN_MEMORY = `
const { createRequire } = require('node:module')
const load = createRequire(process.argv[1] + '/package.json')
const Database = load('better-sqlite3')
const db = new Database(':memory:')
const row = db.prepare('select 1 as one').get()
db.close()
process.stdout.write(JSON.stringify({ one: row.one, version: load('better-sqlite3/package.json').version }))
`

const readRootFile = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8')

describe('better-sqlite3 loads on the running Node', () => {
  it.each(CONSUMERS)('%s opens an in-memory database in a child process', (consumer) => {
    const result = spawnSync(process.execPath, ['-e', OPEN_IN_MEMORY, resolve(ROOT, consumer)], {
      encoding: 'utf8',
      timeout: 30_000,
    })

    const outcome = {
      node: process.version,
      napi: process.versions.napi,
      status: result.status,
      signal: result.signal,
      stderr: result.stderr.trim().slice(0, 2000),
    }
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 0, signal: null })
    expect(JSON.parse(result.stdout)).toMatchObject({ one: 1 })
  })
})

describe('better-sqlite3 in the lockfile', () => {
  it('resolves no better-sqlite3 that needs a newer N-API than the engines floor has', () => {
    const lockfile = readRootFile('pnpm-lock.yaml')
    // `@types/better-sqlite3@7.x` is the type package, not the addon: the lookbehind skips it.
    const majors = [...lockfile.matchAll(/(?<![\w/-])better-sqlite3@(\d+)\.\d+\.\d+/g)].map((m) =>
      Number(m[1]),
    )

    expect(majors.length).toBeGreaterThan(0)
    expect(majors.filter((major) => major >= FIRST_MAJOR_NEEDING_NAPI_10)).toEqual([])
  })
})

describe('better-sqlite3 in the published peer range', () => {
  it('loopzero-agents admits no better-sqlite3 major that needs N-API 10', () => {
    const manifest = JSON.parse(readRootFile('packages/agents/package.json')) as {
      peerDependencies?: Record<string, string>
    }
    const range = manifest.peerDependencies?.['better-sqlite3']

    expect(range, 'packages/agents peerDependencies["better-sqlite3"]').toBeDefined()
    const upper = /^>=\d+ <(\d+)$/.exec(range!.trim())
    expect(upper, `unsupported range shape "${range}"`).not.toBeNull()
    expect(Number(upper![1])).toBeLessThanOrEqual(FIRST_MAJOR_NEEDING_NAPI_10)
  })
})
