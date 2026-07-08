import { describe, it, expectTypeOf } from 'vitest'
import type { LoopZeroConfig } from 'loopzero'
import { defineConfig } from '../../packages/loopzero/src/config/define-config.js'

describe('defineConfig type inference', () => {
  it('should accept partial LoopZeroConfig', () => {
    const config = defineConfig({ port: 4000 })
    expectTypeOf(config).toExtend<Partial<LoopZeroConfig>>()
  })

  it('should accept empty config', () => {
    const config = defineConfig({})
    expectTypeOf(config).toExtend<Partial<LoopZeroConfig>>()
  })

  it('should reject invalid property types at compile time', () => {
    // @ts-expect-error — port must be number
    defineConfig({ port: 'abc' })
  })
})
