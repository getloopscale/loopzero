/**
 * getloopscale/loopzero#67: a fresh project's first `npm run dev` printed four "Sourcemap ... points
 * to missing source files" lines for `node_modules/loopzero/dist/chunk-*.js`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { frameworkDistSourcemaps } from '../../packages/loopzero/src/vite-plugin/framework-dist-sourcemaps.js'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'framework-dist-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function builtFile(relative: string): string {
  const path = join(root, relative)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'export const a = 1\n//# sourceMappingURL=chunk-ABC.js.map\n', 'utf8')
  return path
}

async function load(id: string): Promise<unknown> {
  const hook = frameworkDistSourcemaps().load as (id: string) => Promise<unknown>
  return hook(id)
}

describe('framework dist files in the dev server', () => {
  it('are served without their source map, under npm and under pnpm', async () => {
    for (const relative of [
      'node_modules/loopzero/dist/chunk-ABC.js',
      'node_modules/.pnpm/loopzero-agents@0.5.0/node_modules/loopzero-agents/dist/index.js',
    ]) {
      const result = (await load(builtFile(relative))) as { code: string; map: null }

      expect(result.code).toContain('export const a = 1')
      expect(result.code).not.toContain('sourceMappingURL')
      expect(result.map).toBeNull()
    }
  })

  it('leave every other file to Vite', async () => {
    expect(await load(builtFile('node_modules/react/dist/index.js'))).toBeNull()
    expect(await load(builtFile('src/server/routes/health.js'))).toBeNull()
  })
})
