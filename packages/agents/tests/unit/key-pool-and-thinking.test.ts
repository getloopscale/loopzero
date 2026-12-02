import { describe, expect, it } from 'vitest'

import {
  KeyPoolProviderError,
  modelKeyPool,
  sdkCredentialOptions,
  splitKeyList,
} from '../../src/auth/key-pool.js'
import {
  readThinkingLevel,
  ThinkingLevelError,
  withThinkingParam,
} from '../../src/capability/thinking-level.js'

const POOL_INPUT = { keysVariable: 'APP_MODEL_KEYS', modelVariable: 'APP_MODEL' } as const

describe('splitKeyList', () => {
  it('trims, drops blanks and keeps each key once, in order', () => {
    expect(splitKeyList(' key-two ,key-three,, key-one, key-two')).toEqual([
      'key-two',
      'key-three',
      'key-one',
    ])
  })

  it('reads nothing from an unset or blank list', () => {
    expect(splitKeyList(undefined)).toEqual([])
    expect(splitKeyList('  ')).toEqual([])
  })
})

describe('modelKeyPool', () => {
  it("puts the model's key first, then the other extra keys", () => {
    const pool = modelKeyPool({
      ...POOL_INPUT,
      model: 'openrouter/vendor/model',
      apiKey: 'key-one',
      extraKeys: ['key-two', 'key-one', 'key-three'],
    })
    expect(pool).toEqual({ provider: 'openrouter', keys: ['key-one', 'key-two', 'key-three'] })
  })

  it('builds no pool when the extra keys only repeat the model key', () => {
    expect(
      modelKeyPool({
        ...POOL_INPUT,
        model: 'openrouter/m',
        apiKey: 'key-one',
        extraKeys: ['key-one'],
      }),
    ).toBeUndefined()
    expect(
      modelKeyPool({ ...POOL_INPUT, model: 'bare-model', apiKey: 'key-one', extraKeys: [] }),
    ).toBeUndefined()
  })

  it.each(['bare-model', '/leading-slash'])(
    'refuses extra keys for %s, naming both variables and no key',
    (model) => {
      let error: unknown
      try {
        modelKeyPool({ ...POOL_INPUT, model, apiKey: 'key-one', extraKeys: ['key-two'] })
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(KeyPoolProviderError)
      const refusal = error as KeyPoolProviderError
      expect(refusal.variable).toBe('APP_MODEL_KEYS')
      expect(refusal.message).toBe(
        "APP_MODEL_KEYS needs a APP_MODEL that names its provider, as in <provider>/<model>: the keys are that provider's",
      )
      expect(JSON.stringify(refusal) + refusal.message).not.toContain('key-two')
    },
  )
})

describe('sdkCredentialOptions', () => {
  it('hands the pool under providers.apiKeys and no single key', () => {
    expect(
      sdkCredentialOptions('key-one', { provider: 'openrouter', keys: ['key-one', 'key-two'] }),
    ).toEqual({
      providers: { routes: [], apiKeys: { openrouter: ['key-one', 'key-two'] } },
    })
  })

  it('hands the single key without a pool', () => {
    expect(sdkCredentialOptions('key-one', undefined)).toStrictEqual({ apiKey: 'key-one' })
  })

  it('hands no apiKey field at all without a key or a pool', () => {
    // An `apiKey: undefined` field is not the same as no field to a spread over other options.
    expect(sdkCredentialOptions(undefined, undefined)).not.toHaveProperty('apiKey')
  })
})

describe('readThinkingLevel', () => {
  it('reads a level ignoring case and surrounding space', () => {
    expect(readThinkingLevel(' High ', 'APP_THINKING')).toBe('high')
    expect(readThinkingLevel('MAX', 'APP_THINKING')).toBe('max')
  })

  it('reads nothing from an unset or blank value', () => {
    expect(readThinkingLevel(undefined, 'APP_THINKING')).toBeUndefined()
    expect(readThinkingLevel('  ', 'APP_THINKING')).toBeUndefined()
  })

  it('refuses an unknown level, naming the variable and not the value', () => {
    let error: unknown
    try {
      readThinkingLevel('ultra', 'APP_THINKING')
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ThinkingLevelError)
    expect((error as ThinkingLevelError).variable).toBe('APP_THINKING')
    expect((error as Error).message).toBe(
      'APP_THINKING must be one of off, minimal, low, medium, high, xhigh, max',
    )
  })
})

describe('withThinkingParam', () => {
  it('leaves the model unchanged for off and for no level', () => {
    expect(withThinkingParam('a/m', undefined)).toBe('a/m')
    expect(withThinkingParam('a/m', 'off')).toBe('a/m')
  })

  it('puts the level in model.params, replacing an earlier thinking param and keeping the others', () => {
    expect(withThinkingParam('a/m', 'high')).toEqual({
      id: 'a/m',
      params: [{ id: 'thinking', value: 'high' }],
    })
    const selection = {
      id: 'a/m',
      params: [
        { id: 'thinking', value: 'low' },
        { id: 'temperature', value: '0.2' },
      ],
    }
    expect(withThinkingParam(selection, 'max')).toEqual({
      id: 'a/m',
      params: [
        { id: 'temperature', value: '0.2' },
        { id: 'thinking', value: 'max' },
      ],
    })
  })
})
