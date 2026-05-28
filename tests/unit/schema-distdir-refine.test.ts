import { describe, expect, it } from 'vitest'

import { loopZeroConfigSchema } from '../../packages/loopzero/src/config/schema.js'

/**
 * T2.2 / EC-4 — Zod refine on distDir rejects absolute + parent-relative.
 * Plus default `.loopscale`.
 */

describe('T2.2 — distDir Zod refine (EC-4)', () => {
  it('defaults to .loopscale when omitted', () => {
    const result = loopZeroConfigSchema.parse({})
    expect(result.distDir).toBe('.loopscale')
  })

  it('accepts relative inside cwd', () => {
    expect(() => loopZeroConfigSchema.parse({ distDir: '.loopscale' })).not.toThrow()
    expect(() => loopZeroConfigSchema.parse({ distDir: 'build/output' })).not.toThrow()
  })

  it('EC-4: rejects absolute POSIX path', () => {
    const r = loopZeroConfigSchema.safeParse({ distDir: '/etc' })
    expect(r.success).toBe(false)
    if (!r.success) {
      expect(r.error.issues[0]?.message).toMatch(/relative path/)
    }
  })

  it('EC-4: rejects absolute Windows path', () => {
    const r = loopZeroConfigSchema.safeParse({ distDir: 'C:\\Windows' })
    expect(r.success).toBe(false)
  })

  it('EC-4: rejects parent-relative path', () => {
    const r = loopZeroConfigSchema.safeParse({ distDir: '../outside' })
    expect(r.success).toBe(false)
    if (!r.success) {
      expect(r.error.issues[0]?.message).toMatch(/relative path/)
    }
  })
})

describe('T2.3 — agents.maxRegistries schema', () => {
  it('omitted: agents is undefined', () => {
    const result = loopZeroConfigSchema.parse({})
    expect(result.agents).toBeUndefined()
  })

  it('explicit: agents.maxRegistries accepted', () => {
    const result = loopZeroConfigSchema.parse({ agents: { maxRegistries: 50 } })
    expect(result.agents?.maxRegistries).toBe(50)
  })

  it('default: applied when partial agents block given', () => {
    const result = loopZeroConfigSchema.parse({ agents: {} })
    expect(result.agents?.maxRegistries).toBe(100)
  })

  it('rejects non-positive', () => {
    const r = loopZeroConfigSchema.safeParse({ agents: { maxRegistries: -1 } })
    expect(r.success).toBe(false)
  })
})
