import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { databaseSecrets, readDatabaseSetting } from '../src/database-setting.js'

describe('readDatabaseSetting', () => {
  it('keeps the files when LOOPCLAW_DATABASE is unset, sqlite or files', () => {
    for (const value of [undefined, '', 'sqlite', 'files']) {
      expect(readDatabaseSetting({ LOOPCLAW_DATABASE: value })).toEqual({ engine: 'files' })
    }
  })

  it('selects PostgreSQL for a postgres URL', () => {
    expect(readDatabaseSetting({ LOOPCLAW_DATABASE: 'postgres://u@h/d' })).toEqual({ engine: 'postgres', dsn: 'postgres://u@h/d' })
  })

  it('refuses any other value, naming the variable', () => {
    const error = (() => {
      try {
        readDatabaseSetting({ LOOPCLAW_DATABASE: 'mysql://x' })
      } catch (caught) {
        return caught
      }
    })()
    expect(error).toBeInstanceOf(LoopClawConfigError)
    expect((error as LoopClawConfigError).variable).toBe('LOOPCLAW_DATABASE')
  })
})

describe('databaseSecrets', () => {
  it('masks the whole URL and its password, encoded and decoded', () => {
    const dsn = 'postgres://claw:p%40ss@db.example:5432/claw' // trufflehog:ignore -- fake DSN, db.example never resolves
    expect(databaseSecrets(readDatabaseSetting({ LOOPCLAW_DATABASE: dsn }))).toEqual([dsn, 'p%40ss', 'p@ss'])
  })
})
