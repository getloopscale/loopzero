import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('orchestration behavior (live, no Vite)', () => {
  // These tests invoke orchestrateDev directly via a stubbed fetch + spawn
  // to verify the contract dev.ts relies on. They duplicate orchestrator
  // unit tests intentionally — proving the integration assumption.
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'services-dev-wireup-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('orchestrateDev returns allHealthy=true for empty services without spawning', async () => {
    const { orchestrateDev } = await import('../../packages/loopzero/src/services/index.js')
    const result = await orchestrateDev({
      cwd: tmp,
      services: {},
      installSignalHandlers: false,
    })
    expect(result.allHealthy).toBe(true)
    expect(result.spawned).toEqual([])
  })
})
