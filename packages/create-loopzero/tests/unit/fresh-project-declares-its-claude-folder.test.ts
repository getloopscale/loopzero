/**
 * getloopscale/loopzero#67: the first `npm run dev` of a fresh project warned that `.claude/` was
 * present but not declared, although the scaffold wrote that folder itself.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { scaffold } from '../../src/index.js'

let targetDir: string

beforeEach(() => {
  targetDir = join(mkdtempSync(join(tmpdir(), 'create-loopzero-claude-')), 'app')
})
afterEach(() => {
  rmSync(join(targetDir, '..'), { recursive: true, force: true })
})

describe('the .claude folder of a fresh project', () => {
  it('is declared in .loopzero/config.json with nothing imported into the agent', () => {
    scaffold(targetDir, 'app')

    expect(existsSync(join(targetDir, '.claude'))).toBe(true)
    const config = JSON.parse(readFileSync(join(targetDir, '.loopzero/config.json'), 'utf8')) as {
      compat: { adapters: unknown[] }
    }
    expect(config.compat.adapters).toEqual([{ kind: 'claude-code' }])
  })
})
