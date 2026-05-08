import { describe, it, expectTypeOf } from 'vitest'
import { defineConfig } from 'loopzero'
import type { LoopZeroConfig } from 'loopzero'

describe('defineConfig type inference', () => {
  it('should accept partial LoopZeroConfig', () => {
    const config = defineConfig({ port: 4000 })
    expectTypeOf(config).toMatchTypeOf<Partial<LoopZeroConfig>>()
  })

  it('should accept empty config', () => {
    const config = defineConfig({})
    expectTypeOf(config).toMatchTypeOf<Partial<LoopZeroConfig>>()
  })

  it('should reject invalid property types at compile time', () => {
    // @ts-expect-error — port must be number
    defineConfig({ port: 'abc' })
  })
})
