import { describe, it, expect, beforeEach } from 'vitest'
import { scaffold } from '../../packages/create-loopzero/src/index.js'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let tempBase: string

beforeEach(() => {
  // `mkdtempSync`, not a name built from a clock or a counter: this directory is WRITTEN to, and
  // a name another process can predict is a window to pre-create it as a symlink and redirect
  // every write (CodeQL `js/insecure-temporary-file`).
  tempBase = mkdtempSync(join(tmpdir(), 'loopzero-scaffold-'))
  mkdirSync(tempBase, { recursive: true })
})

describe('scaffold', () => {
  it('should generate correct project structure with all expected files', () => {
    const targetDir = join(tempBase, 'my-app')
    scaffold(targetDir, 'my-app')

    expect(existsSync(join(targetDir, 'src/app/page.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/layout.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/routes/health.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'index.html'))).toBe(true)
    expect(existsSync(join(targetDir, 'loopzero.config.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'tsconfig.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'package.json'))).toBe(true)
    // Live create-loopzero default ships real public assets (not a .gitkeep stub).
    expect(existsSync(join(targetDir, 'public/robots.txt'))).toBe(true)
  })
})
