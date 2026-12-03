import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  assertInstanceConfigWritable,
  defineInstanceConfig,
  InstanceConfigError,
} from '../../src/instance-config/index.js'

function refusal(work: () => unknown): InstanceConfigError {
  try {
    work()
  } catch (error) {
    if (error instanceof InstanceConfigError) return error
    throw error
  }
  throw new Error('expected an InstanceConfigError')
}

describe('assertInstanceConfigWritable', () => {
  it('accepts values the file can hold, and skips undefined ones', () => {
    expect(() => {
      assertInstanceConfigWritable({ DEMO_A: 'v 1', DEMO_B: undefined, DEMO_C: '' })
    }).not.toThrow()
  })

  it('names the kind of character it refuses', () => {
    const cases = [
      ['sec"ret', 'a double quote'],
      ['sec\\ret', 'a backslash'],
      ['sec\nret', 'a line break'],
      ['sec\rret', 'a line break'],
    ] as const
    for (const [bad, kind] of cases) {
      const error = refusal(() => {
        assertInstanceConfigWritable({ DEMO_KEY: bad })
      })
      expect(error.message).toBe(
        `the value of DEMO_KEY contains ${kind}, which the file cannot hold`,
      )
    }
  })

  it('refuses a double quote, a backslash, a line feed and a carriage return, naming the key and never the value', () => {
    for (const bad of ['sec"ret', 'sec\\ret', 'sec\nret', 'sec\rret']) {
      const error = refusal(() => {
        assertInstanceConfigWritable({ DEMO_OK: 'fine', DEMO_KEY: bad })
      })
      expect(error.code).toBe('instance_config_unwritable_value')
      expect(error.variable).toBe('DEMO_KEY')
      expect(error.message).toContain('DEMO_KEY')
      expect(error.message).not.toContain(bad)
    }
  })
})

describe('write', () => {
  it('names the key of an unwritable value in the error variable', async () => {
    const config = defineInstanceConfig({ app: 'demo', keys: { DEMO_A: {} } })
    const file = join(mkdtempSync(join(tmpdir(), 'ic-writable-')), 'c.env')

    const error = await config.write(file, { DEMO_A: 'a"b' }, { force: false }).then(
      () => undefined,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(InstanceConfigError)
    expect((error as InstanceConfigError).variable).toBe('DEMO_A')
  })
})
