import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { TurnAgent } from '../src/agent-port.js'
import { createAgentFactory, sessionAgentOptions, type CreateAgent } from '../src/control-plane/agent-factory.js'
import { parseFallbackModels, parseThinkingLevel, toSdkAgentOptions } from '../src/agent/create-agent.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { requireModel } from '../src/control-plane/settings.js'
import { processSecrets } from '../src/secrets.js'

describe('provider settings', () => {
  it('reads the thinking level and the fallback model', () => {
    expect(parseThinkingLevel(undefined)).toBeUndefined()
    expect(parseThinkingLevel(' High ')).toBe('high')
    expect(parseThinkingLevel('MAX')).toBe('max')
    expect(() => parseThinkingLevel('ultra')).toThrow('LOOPCLAW_THINKING')
    expect(parseFallbackModels(undefined)).toEqual([])
    expect(parseFallbackModels('  ')).toEqual([])
    expect(parseFallbackModels(' b/model ')).toEqual(['b/model'])
    expect(parseFallbackModels('b/model, c/model ,,b/model')).toEqual(['b/model', 'c/model'])
  })
})

describe('model fallback wiring (OC-47)', () => {
  const primary: TurnAgent = { send: async () => ({ stream: async function* () {}, wait: async () => ({ status: 'finished' }), cancel: async () => {} }) }

  it('hands the fallback model to the SDK as modelFallback, with the thinking level, on one agent', async () => {
    const built: Array<{ model: string; thinking?: string; modelFallback?: unknown }> = []
    const create: CreateAgent = async (options) => {
      built.push({ model: options.model, ...(options.thinking === undefined ? {} : { thinking: options.thinking }), modelFallback: options.modelFallback })
      return primary
    }
    const env = { LOOPCLAW_MODEL: 'a', LOOPCLAW_MODEL_FALLBACK: 'b', LOOPCLAW_THINKING: 'high', OPENROUTER_API_KEY: 'k' }
    const agent = await createAgentFactory(env, create)()
    expect(agent).toBe(primary)
    expect(built).toEqual([{ model: 'a', thinking: 'high', modelFallback: { models: ['b'] } }])
  })

  it('sets no modelFallback without a fallback, or when it names the primary', async () => {
    const seen: unknown[] = []
    const create: CreateAgent = async (options) => (seen.push(options.modelFallback), primary)
    await createAgentFactory({ LOOPCLAW_MODEL: 'a', OPENROUTER_API_KEY: 'k' }, create)()
    await createAgentFactory({ LOOPCLAW_MODEL: 'a', LOOPCLAW_MODEL_FALLBACK: 'a', OPENROUTER_API_KEY: 'k' }, create)()
    expect(seen).toEqual([undefined, undefined])
  })

  it('hands a comma-separated list over in its order, without the primary', async () => {
    const seen: unknown[] = []
    const create: CreateAgent = async (options) => (seen.push(options.modelFallback), primary)
    await createAgentFactory({ LOOPCLAW_MODEL: 'a', LOOPCLAW_MODEL_FALLBACK: 'c, a ,b', OPENROUTER_API_KEY: 'k' }, create)()
    expect(seen).toEqual([{ models: ['c', 'b'] }])
  })

  it('reaches a chat session agent too, so a channel turn fails over like a /control turn', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-failover-'))
    const env = { LOOPCLAW_MODEL: 'a', LOOPCLAW_MODEL_FALLBACK: 'b', OPENROUTER_API_KEY: 'k' }
    expect(sessionAgentOptions(env, workspace).modelFallback).toEqual({ models: ['b'] })
    expect(sessionAgentOptions({ ...env, LOOPCLAW_MODEL_FALLBACK: 'a' }, workspace).modelFallback).toBeUndefined()
  })
})

describe('several keys of one provider (OC-47)', () => {
  const ENV = { LOOPCLAW_MODEL: 'openrouter/vendor/model', OPENROUTER_API_KEY: 'key-one' }

  it('reads no pool without LOOPCLAW_MODEL_KEYS', () => {
    expect(requireModel(ENV).keyPool).toBeUndefined()
  })

  it('puts the model key first, then the extra keys in their order, each once', () => {
    expect(requireModel({ ...ENV, LOOPCLAW_MODEL_KEYS: ' key-two ,key-three,, key-one, key-two' }).keyPool).toEqual({
      provider: 'openrouter',
      keys: ['key-one', 'key-two', 'key-three'],
    })
  })

  it('reads no pool when the extra keys only repeat the model key', () => {
    expect(requireModel({ ...ENV, LOOPCLAW_MODEL_KEYS: 'key-one' }).keyPool).toBeUndefined()
  })

  it('refuses extra keys for a model that names no provider, naming the variable and no key', () => {
    let refusal: unknown
    try {
      requireModel({ LOOPCLAW_MODEL: 'bare-model', LOOPZERO_API_KEY: 'key-one', LOOPCLAW_MODEL_KEYS: 'key-two' })
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(LoopClawConfigError)
    expect((refusal as LoopClawConfigError).variable).toBe('LOOPCLAW_MODEL_KEYS')
    expect((refusal as LoopClawConfigError).message).not.toContain('key-two')
  })

  it('hands the SDK the pool in place of the single key, on a /control agent and on a chat session', async () => {
    const env = { ...ENV, LOOPCLAW_MODEL_KEYS: 'key-two' }
    const pooled = { providers: { routes: [], apiKeys: { openrouter: ['key-one', 'key-two'] } } }
    let control: Record<string, unknown> = {}
    const create: CreateAgent = async (options) => {
      control = toSdkAgentOptions(options) as Record<string, unknown>
      return { send: async () => ({ stream: async function* () {}, wait: async () => ({ status: 'finished' }), cancel: async () => {} }) }
    }
    await createAgentFactory(env, create)()
    expect(control).toMatchObject(pooled)
    expect(control).not.toHaveProperty('apiKey')
    expect(control).not.toHaveProperty('keyPool')

    const session = toSdkAgentOptions(sessionAgentOptions(env, mkdtempSync(join(tmpdir(), 'loopclaw-pool-')))) as Record<string, unknown>
    expect(session).toMatchObject(pooled)
    expect(session).not.toHaveProperty('apiKey')
  })

  it('keeps the single key for the SDK when there is no pool', () => {
    const session = toSdkAgentOptions(sessionAgentOptions(ENV, mkdtempSync(join(tmpdir(), 'loopclaw-pool-')))) as Record<string, unknown>
    expect(session.apiKey).toBe('key-one')
    expect(session).not.toHaveProperty('providers')
  })

  it('keeps every extra key out of what the process prints and replies', () => {
    const secrets = processSecrets({ env: { ...ENV, LOOPCLAW_MODEL_KEYS: 'key-two, key-three' } }, { controlToken: undefined, webchatToken: undefined }, { secrets: [] })
    expect(secrets).toEqual(expect.arrayContaining(['key-one', 'key-two', 'key-three']))
  })
})
