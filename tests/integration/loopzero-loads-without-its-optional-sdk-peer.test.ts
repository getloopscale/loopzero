import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * `loopzero-sdk` is an optional peer of `loopzero`. npm keeps it out of the app's top level and nests
 * it under `loopzero-agents`, which depends on it, so an app that never installs the SDK has a copy
 * `loopzero-agents` can reach and `loopzero` cannot. `loopzero@0.9.1` imported `runPreToolCall` at
 * module level in its MCP handler, and `import('loopzero')` in such an app threw
 * `ERR_MODULE_NOT_FOUND` for `loopzero-sdk`.
 *
 * The probe reproduces that layout on the built package: a resolve hook refuses `loopzero-sdk` to
 * any module inside `packages/loopzero/dist` and lets every other importer through.
 */
const ROOT = join(import.meta.dirname, '..', '..')
const DIST = join(ROOT, 'packages', 'loopzero', 'dist')

const HOOK = `
export async function resolve(specifier, context, next) {
  const fromLoopzero = context.parentURL?.includes('/packages/loopzero/dist/')
  if (fromLoopzero && (specifier === 'loopzero-sdk' || specifier.startsWith('loopzero-sdk/'))) {
    const err = new Error("Cannot find package 'loopzero-sdk' imported from " + context.parentURL)
    err.code = 'ERR_MODULE_NOT_FOUND'
    throw err
  }
  return next(specifier, context)
}
`

function importWithoutTheSdk(entry: string): string {
  const register = `import { register } from 'node:module'; register(${JSON.stringify(
    `data:text/javascript,${encodeURIComponent(HOOK)}`,
  )});`
  const probe = `await import(${JSON.stringify(pathToFileURL(join(DIST, entry)).href)}); console.log('loaded')`
  try {
    return execFileSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,${encodeURIComponent(register)}`,
        '--input-type=module',
        '-e',
        probe,
      ],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 },
    ).trim()
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? err)
    return stderr.split('\n').find((l) => /Error|Cannot/.test(l)) ?? stderr
  }
}

describe.skipIf(!existsSync(join(DIST, 'index.js')))(
  'loopzero without its optional loopzero-sdk peer',
  () => {
    it('loads the main entry', () => {
      expect(importWithoutTheSdk('index.js')).toBe('loaded')
    })

    it('loads the server/agent entry, which serves tools over MCP', () => {
      expect(importWithoutTheSdk(join('server', 'agent', 'index.js'))).toBe('loaded')
    })
  },
)
