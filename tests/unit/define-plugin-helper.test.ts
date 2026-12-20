import { describe, expect, expectTypeOf, it } from 'vitest'
import { definePlugin } from '../../packages/loopzero/src/server/plugin-types.js'
import type { LoopZeroPlugin } from '../../packages/loopzero/src/server/plugin-types.js'

describe('definePlugin() identity helper', () => {
  it('returns input unchanged — pure identity function (happy path)', () => {
    const input: LoopZeroPlugin = {
      name: 'pure-identity',
      register: () => {},
    }
    const output = definePlugin(input)
    expect(output).toBe(input)
  })

  it('inferred return type is LoopZeroPlugin (type test)', () => {
    const plugin = definePlugin({
      name: 'inferred',
      register: () => {},
    })
    expectTypeOf(plugin).toEqualTypeOf<LoopZeroPlugin>()
    expect(plugin.name).toBe('inferred')
  })

  it('rejects missing name at compile time (TS @ts-expect-error)', () => {
    // @ts-expect-error — name is required
    const _bad = definePlugin({ register: () => {} })
    expect(typeof _bad).toBe('object')
  })
})
