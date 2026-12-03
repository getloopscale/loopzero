import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { defineInstanceConfig, InstanceConfigError } from '../../src/instance-config/index.js'

const mk = () => mkdtempSync(join(tmpdir(), 'ic-set-'))
const cfg = defineInstanceConfig({
  app: 'demo',
  keys: {
    DEMO_A: {},
    DEMO_B: {
      parse: (raw) => {
        if (raw === 'bad') throw new Error('x')
        return raw
      },
    },
  },
})

describe('setEntry', () => {
  it('replaces the key last, after the includes, and keeps comments and other lines in place', async () => {
    const dir = mk()
    const file = join(dir, 'demo.env')
    writeFileSync(join(dir, 'more.env'), 'DEMO_A="from include"\n')
    writeFileSync(file, '# owner notes\nDEMO_A="old"\ninclude "more.env"\nDEMO_B="keep"\n')
    expect(cfg.values(file)).toEqual({ DEMO_A: 'from include', DEMO_B: 'keep' })

    await cfg.setEntry(file, 'DEMO_A', 'new')

    expect(readFileSync(file, 'utf8')).toBe(
      '# owner notes\ninclude "more.env"\nDEMO_B="keep"\nDEMO_A="new"\n',
    )
    expect(cfg.values(file)).toEqual({ DEMO_A: 'new', DEMO_B: 'keep' })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('removes a key given undefined and creates an absent file', async () => {
    const dir = mk()
    const file = join(dir, 'demo', 'demo.env')
    await cfg.setEntry(file, 'DEMO_A', 'one')
    expect(readFileSync(file, 'utf8')).toBe('DEMO_A="one"\n')
    await cfg.setEntry(file, 'DEMO_A', undefined)
    expect(readFileSync(file, 'utf8')).toBe('')
    expect(cfg.values(join(dir, 'absent.env'))).toEqual({})
  })

  it('refuses an undeclared key, a refused or unwritable value and a multi-line value, leaving the file alone', async () => {
    const dir = mk()
    const file = join(dir, 'demo.env')
    const before = 'DEMO_A="line one\nline two"\n'
    writeFileSync(file, before)
    await expect(cfg.setEntry(file, 'OTHER', 'x')).rejects.toBeInstanceOf(InstanceConfigError)
    await expect(cfg.setEntry(file, 'DEMO_B', 'bad')).rejects.toThrow(/DEMO_B/)
    await expect(cfg.setEntry(file, 'DEMO_B', 'has "quote"')).rejects.toThrow(/double quote/)
    await expect(cfg.setEntry(file, 'DEMO_A', 'x')).rejects.toMatchObject({
      code: 'instance_config_multiline_value',
    })
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})
