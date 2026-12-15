import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Opens an in-memory database with the better-sqlite3 each package here installs, in a child
 * process, on the Node that runs this suite. CI runs it on the engines floor, 22.19.
 *
 * A prebuilt binary compiled for a newer N-API than Node implements is not rejected with an error:
 * better-sqlite3 13, which needs N-API 10, killed Node 22.12 (N-API 9) with SIGSEGV on the first
 * `new Database()`. In vitest that killed the fork running the test file, and the only output was
 * "Worker exited unexpectedly" (getloopscale/loopzero-sdk#17 has the same crash in the SDK). Node
 * 22.19 implements N-API 10. The child process keeps this test readable: loading the addon
 * in-process would kill the worker running it the same way.
 */

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(__dirname, '../..')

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
