import { describe, expect, expectTypeOf, it } from 'vitest'
import * as loopzero from '../../packages/loopzero/src/server/index.js'
import type {
  PoolLike,
  StorageConfig,
  StorageAdapter,
} from '../../packages/loopzero/src/server/index.js'

describe('T1.3 — StorageManager re-exported from loopzero/server barrel', () => {
  it('exports getStorageManager as a value', () => {
    expect(typeof loopzero.getStorageManager).toBe('function')
  })

  it('exports StorageManager class', () => {
    expect(typeof loopzero.StorageManager).toBe('function')
    const m = new loopzero.StorageManager()
    expect(m).toBeInstanceOf(loopzero.StorageManager)
  })

  it('StorageConfig type is importable', () => {
    const sample: StorageConfig = { servers: {} }
    expectTypeOf(sample).toExtend<StorageConfig>()
    expect(sample.servers).toBeDefined()
  })

  it('StorageAdapter type is importable (intersection-friendly)', () => {
    const sample: StorageAdapter = {
      name: 'in-mem',
      dispose: () => Promise.resolve(),
    }
    expect(sample.name).toBe('in-mem')
  })

  it('PoolLike type still importable from server barrel (BC)', () => {
    const sample: PoolLike = {
      query: () => Promise.resolve({ rows: [] }),
    }
    expect(typeof sample.query).toBe('function')
  })

  it('singleton returned across calls', () => {
    const a = loopzero.getStorageManager()
    const b = loopzero.getStorageManager()
    expect(a).toBe(b)
  })
})
