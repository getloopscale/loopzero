import { describe, expect, it, vi } from 'vitest'

import type * as ErrorModule from '../../src/core/contracts/loopzero-error.js'
import type * as EnvelopeModule from '../../src/core/contracts/server-error-to-envelope.js'

/**
 * The published package holds more than one copy of `LoopZeroError`: the library entries and the
 * CLI server are bundled apart. An error an app builds from `loopzero/server/http` must keep its
 * code when the CLI's copy maps it, or every typed error answers 500.
 */

/** A fresh copy of the error module and of the mapper, as a second bundle would load them. */
async function anotherCopy(): Promise<{
  errors: typeof ErrorModule
  envelope: typeof EnvelopeModule
}> {
  vi.resetModules()
  const errors = await import('../../src/core/contracts/loopzero-error.js')
  const envelope = await import('../../src/core/contracts/server-error-to-envelope.js')
  return { errors, envelope }
}

describe('LoopZeroError from another copy of the module', () => {
  it('keeps its code through the other copy of serverErrorToEnvelope', async () => {
    const app = await anotherCopy()
    const server = await anotherCopy()
    expect(server.errors.LoopZeroError).not.toBe(app.errors.LoopZeroError)

    const thrown = new app.errors.LoopZeroError({ code: 'CONFLICT', message: 'already taken' })

    expect(server.envelope.serverErrorToEnvelope(thrown)).toMatchObject({
      code: 'CONFLICT',
      message: 'already taken',
    })
  })

  it('is an instance of the other copy, and a plain Error is not', async () => {
    const app = await anotherCopy()
    const server = await anotherCopy()

    expect(new app.errors.LoopZeroError({ code: 'CONFLICT', message: 'x' })).toBeInstanceOf(
      server.errors.LoopZeroError,
    )
    expect(new app.errors.NotFoundError()).toBeInstanceOf(server.errors.LoopZeroError)
    expect(new Error('x')).not.toBeInstanceOf(server.errors.LoopZeroError)
    expect({ name: 'LoopZeroError', code: 'CONFLICT' }).not.toBeInstanceOf(
      server.errors.LoopZeroError,
    )
  })

  it('keeps instanceof of a subclass strict', async () => {
    const { errors } = await anotherCopy()

    expect(new errors.LoopZeroError({ code: 'CONFLICT', message: 'x' })).not.toBeInstanceOf(
      errors.NotFoundError,
    )
    expect(new errors.NotFoundError()).toBeInstanceOf(errors.NotFoundError)
  })
})
