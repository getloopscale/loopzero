import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import {
  BUILD_HOOK_TIMEOUT_MS,
  buildLoopZeroPackageOnce,
} from '../integration/_helpers/build-loopzero-package.js'

const loopZeroDistDir = resolve(__dirname, '../../packages/loopzero/dist')

describe('Smoke: Import Validation from dist/', () => {
  beforeAll(() => {
    // Shared mutex-guarded build of loopzero
    buildLoopZeroPackageOnce()
  }, BUILD_HOOK_TIMEOUT_MS)

  it('should run CLI --help without error', () => {
    // `execFileSync` with an argv array, not a command string: the paths interpolated here are
    // absolute and come from wherever the repository happens to sit, so a directory with a
    // space (or anything the shell treats as syntax) changed what ran. No shell, no parsing
    // (CodeQL `js/shell-command-injection-from-environment`).
    const output = execFileSync(
      process.execPath,
      [resolve(loopZeroDistDir, 'cli/index.js'), '--help'],
      {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    expect(output).toContain('loopzero')
  })
})
