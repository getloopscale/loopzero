import 'reflect-metadata'
import { describe, it, expect } from 'vitest'
import { createDecorator, SetMetadata, Reflector } from '../../src/decorators/set-metadata.js'
import { Get } from '../../src/index.js'

// Bun lacks emitDecoratorMetadata support (same as esbuild). Tests using
// decorator syntax require SWC compilation provided by vitest. Skip on Bun.
const isVitest = typeof process !== 'undefined' && !!process.env.VITEST

// ─── Role decorator (NestJS Reflector pattern) ───

const Roles = createDecorator<string[]>()
const reflector = new Reflector()

describe.skipIf(!isVitest)('@SetMetadata + createDecorator + Reflector', () => {
  it('test_create_decorator_sets_metadata_on_method', () => {
    class Ctrl {
      @Roles(['admin', 'editor'])
      @Get()
      create() {}
    }
    const roles = reflector.get(Roles, Ctrl, 'create')
    expect(roles).toEqual(['admin', 'editor'])
  })

  it('test_create_decorator_sets_metadata_on_class', () => {
    @Roles(['superadmin'])
    class Ctrl {
      name = 'Ctrl'
    }
    const roles = reflector.get(Roles, Ctrl)
    expect(roles).toEqual(['superadmin'])
  })

  it('test_set_metadata_with_string_key', () => {
    class Ctrl {
      @SetMetadata('isPublic', true)
      @Get()
      health() {}
    }
    const isPublic = reflector.getByKey<boolean>('isPublic', Ctrl, 'health')
    expect(isPublic).toBe(true)
  })

  it('test_reflector_returns_undefined_when_no_metadata', () => {
    class Ctrl {
      @Get()
      noMeta() {}
    }
    expect(reflector.get(Roles, Ctrl, 'noMeta')).toBeUndefined()
  })

  it('test_multiple_decorators_independent', () => {
    const Permissions = createDecorator<string[]>()

    class Ctrl {
      @Roles(['admin'])
      @Permissions(['read', 'write'])
      @Get()
      handler() {}
    }

    expect(reflector.get(Roles, Ctrl, 'handler')).toEqual(['admin'])
    expect(reflector.get(Permissions, Ctrl, 'handler')).toEqual(['read', 'write'])
  })
})
