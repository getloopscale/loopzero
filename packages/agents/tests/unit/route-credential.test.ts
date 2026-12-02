import { describe, expect, it } from 'vitest'

import {
  KEYLESS_MODEL_KEY,
  resolveRouteCredential,
  resolveSharedModelKey,
  RouteCredentialMissingError,
  RouteKeyMismatchError,
  type RouteCredentialInput,
} from '../../src/auth/route-credential.js'

// Key-shaped fixtures are assembled at run time: a literal with a vendor prefix trips push-protection
// secret scanning even though none of these is a real key. The SDK's `providerFromApiKeyPrefix`
// attributes each shape to its vendor, which is what the mismatch check needs.
const ANTHROPIC_SHAPED = ['sk', 'ant', 'api03', 'route', 'fixture'].join('-')
const OPENAI_SHAPED = ['sk', 'proj', 'route', 'fixture'].join('-')
const HF_SHAPED = ['hf', 'route', 'fixture'].join('_')

const SHARED = ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'] as const

function resolve(
  env: Record<string, string>,
  model: string,
  extra: Partial<RouteCredentialInput> = {},
) {
  return resolveRouteCredential({
    env,
    model,
    sharedKeyVariables: [...SHARED] as [string, ...string[]],
    ...extra,
  })
}

function refusal(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('expected a refusal')
}

/** Everything an error carries that could reach a log: message, own fields and its JSON form. */
function everythingPrinted(error: Error): string {
  return [
    error.message,
    String(error.stack),
    JSON.stringify(error),
    JSON.stringify(Object.entries(error)),
  ].join('\n')
}

describe('resolveSharedModelKey', () => {
  it('takes the first shared variable that holds a value, trimmed', () => {
    expect(
      resolveSharedModelKey({
        env: { LOOPZERO_API_KEY: ' a ', OPENROUTER_API_KEY: 'b' },
        sharedKeyVariables: SHARED,
      }),
    ).toBe('a')
  })

  it('counts a blank shared variable as unset', () => {
    expect(
      resolveSharedModelKey({
        env: { LOOPZERO_API_KEY: '  ', OPENROUTER_API_KEY: 'b' },
        sharedKeyVariables: SHARED,
      }),
    ).toBe('b')
  })

  it('answers undefined when no shared variable is set', () => {
    expect(resolveSharedModelKey({ env: {}, sharedKeyVariables: SHARED })).toBeUndefined()
  })

  it('accepts any key shape and ignores a stray provider pin', () => {
    const env = { OPENROUTER_API_KEY: ANTHROPIC_SHAPED, LOOPZERO_PROVIDER: 'anthropic' }
    expect(resolveSharedModelKey({ env, sharedKeyVariables: SHARED })).toBe(ANTHROPIC_SHAPED)
  })
})

describe('resolveRouteCredential on a registered custom provider', () => {
  const customProviders = [
    { name: 'particle', baseUrl: 'https://particle.example/v1', keyEnv: 'PARTICLE_API_KEY' },
  ]

  it("runs the model on the provider's own variable, even with shared keys set", () => {
    const env = { PARTICLE_API_KEY: 'pk', OPENROUTER_API_KEY: 'shared' }
    expect(resolve(env, 'particle/particle-1', { customProviders })).toEqual({
      apiKey: 'pk',
      origin: 'custom',
    })
  })

  it('refuses a blank provider variable, naming it', () => {
    const error = refusal(() =>
      resolve({ PARTICLE_API_KEY: ' ', OPENROUTER_API_KEY: 'shared' }, 'particle/particle-1', {
        customProviders,
      }),
    )
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.message).toBe('set PARTICLE_API_KEY to the particle provider key')
    expect((error as RouteCredentialMissingError).variable).toBe('PARTICLE_API_KEY')
    expect((error as RouteCredentialMissingError).variables).toEqual(['PARTICLE_API_KEY'])
  })

  it('leaves a model without the provider prefix to the other rules', () => {
    expect(
      resolve({ OPENROUTER_API_KEY: 'shared', PARTICLE_API_KEY: 'pk' }, 'particlex/m', {
        customProviders,
      }),
    ).toEqual({
      apiKey: 'shared',
      origin: 'shared',
    })
  })
})

describe('resolveRouteCredential on the subscription route', () => {
  it('takes the shared key when one is set', () => {
    expect(resolve({ OPENROUTER_API_KEY: 'k' }, 'openai-chatgpt/gpt-5')).toEqual({
      apiKey: 'k',
      origin: 'subscription',
    })
  })

  it('takes the keyless sentinel without one, instead of refusing', () => {
    expect(resolve({}, 'openai-chatgpt/gpt-5')).toEqual({
      apiKey: KEYLESS_MODEL_KEY,
      origin: 'subscription',
    })
    expect(KEYLESS_MODEL_KEY).toBe('local')
  })
})

describe('resolveRouteCredential on a keyless route', () => {
  it.each(['ollama/qwen2.5:0.5b', 'lmstudio/any', 'meta/muse-spark-1.3', 'muse/muse-spark-1.3'])(
    'never hands %s a cloud key',
    (model) => {
      expect(resolve({ OPENROUTER_API_KEY: 'cloud', LOOPZERO_API_KEY: 'cloud-2' }, model)).toEqual({
        apiKey: KEYLESS_MODEL_KEY,
        origin: 'keyless',
      })
    },
  )
})

describe('resolveRouteCredential on a cloud route', () => {
  it('keeps the shared key first over the route provider key', () => {
    expect(
      resolve(
        { ANTHROPIC_API_KEY: ANTHROPIC_SHAPED, OPENROUTER_API_KEY: 'shared' },
        'anthropic/claude-sonnet-4-5',
      ),
    ).toEqual({
      apiKey: 'shared',
      origin: 'shared',
    })
  })

  it("falls back to the route provider's own variable, trimmed", () => {
    expect(
      resolve({ ANTHROPIC_API_KEY: ` ${ANTHROPIC_SHAPED} ` }, 'anthropic/claude-sonnet-4-5'),
    ).toEqual({
      apiKey: ANTHROPIC_SHAPED,
      origin: 'route',
    })
  })

  it('reads every key variable of the profile, in its order', () => {
    expect(resolve({ HF_TOKEN: HF_SHAPED }, 'huggingface/Qwen/Qwen2.5-7B-Instruct').apiKey).toBe(
      HF_SHAPED,
    )
    expect(
      resolve({ HUGGINGFACE_API_KEY: HF_SHAPED }, 'huggingface/Qwen/Qwen2.5-7B-Instruct').apiKey,
    ).toBe(HF_SHAPED)
  })

  it("reads a provider's primary variable even when another provider also lists it first", () => {
    // gemini's profile lists OPENROUTER_API_KEY first, which is also openrouter's primary key.
    const result = resolveRouteCredential({
      env: { OPENROUTER_API_KEY: 'g' },
      model: 'gemini/x',
      sharedKeyVariables: ['LOOPZERO_API_KEY'],
    })
    expect(result).toEqual({ apiKey: 'g', origin: 'route' })
  })

  it("refuses a route with no key, naming the provider's variables and the shared ones", () => {
    const error = refusal(() =>
      resolve({}, 'huggingface/Qwen/Qwen2.5-7B-Instruct'),
    ) as RouteCredentialMissingError
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.message).toBe(
      'set HF_TOKEN or HUGGINGFACE_API_KEY to the huggingface key the "huggingface/Qwen/Qwen2.5-7B-Instruct" route needs, or LOOPZERO_API_KEY or OPENROUTER_API_KEY to a shared model key',
    )
    expect(error.variable).toBe('HF_TOKEN')
    expect(error.variables).toEqual([
      'HF_TOKEN',
      'HUGGINGFACE_API_KEY',
      'LOOPZERO_API_KEY',
      'OPENROUTER_API_KEY',
    ])
  })

  it("never reads another provider's primary key listed as a compatibility fallback", () => {
    const run = () =>
      resolveRouteCredential({
        env: { OPENAI_API_KEY: OPENAI_SHAPED },
        model: 'openrouter/vendor/model',
        sharedKeyVariables: ['LOOPZERO_API_KEY'],
      })
    const error = refusal(run) as RouteCredentialMissingError
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.variables).toEqual(['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY'])
  })

  it('never reads a profile variable that holds an endpoint or an account id', () => {
    const error = refusal(() =>
      resolve({ CLOUDFLARE_ACCOUNT_ID: 'acct' }, 'cloudflare/llama'),
    ) as RouteCredentialMissingError
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.variables).toEqual([
      'CLOUDFLARE_API_TOKEN',
      'LOOPZERO_API_KEY',
      'OPENROUTER_API_KEY',
    ])
  })

  it('reads no variable for a provider that does not sign in with an API key', () => {
    const error = refusal(() =>
      resolve({ AWS_BEARER_TOKEN_BEDROCK: 'bearer' }, 'bedrock/claude'),
    ) as RouteCredentialMissingError
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.message).toBe('set LOOPZERO_API_KEY or OPENROUTER_API_KEY to the model key')
  })

  it('refuses a provider the SDK does not know, naming the preferred shared variable', () => {
    const error = refusal(() => resolve({}, 'openai-codex/gpt-5')) as RouteCredentialMissingError
    expect(error).toBeInstanceOf(RouteCredentialMissingError)
    expect(error.message).toBe('set LOOPZERO_API_KEY or OPENROUTER_API_KEY to the model key')
    expect(error.variable).toBe('LOOPZERO_API_KEY')
    expect(error.variables).toEqual(['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'])
  })

  it('does not count a shared variable as the route provider own variable', () => {
    const error = refusal(() => resolve({}, 'openrouter/ollama/x')) as RouteCredentialMissingError
    expect(error.message).toBe('set LOOPZERO_API_KEY or OPENROUTER_API_KEY to the model key')
  })

  it("refuses another vendor's key in the route variable, naming the variable and never the key", () => {
    const error = refusal(() =>
      resolve({ ANTHROPIC_API_KEY: OPENAI_SHAPED }, 'anthropic/claude-sonnet-4-5'),
    )
    expect(error).toBeInstanceOf(RouteKeyMismatchError)
    expect((error as RouteKeyMismatchError).variable).toBe('ANTHROPIC_API_KEY')
    expect((error as RouteKeyMismatchError).provider).toBe('anthropic')
    expect(error.message.startsWith('ANTHROPIC_API_KEY does not hold a anthropic key: ')).toBe(true)
    expect(everythingPrinted(error)).not.toContain(OPENAI_SHAPED)
  })

  it('ignores a stray provider pin for the route key', () => {
    expect(
      resolve(
        { ANTHROPIC_API_KEY: ANTHROPIC_SHAPED, LOOPZERO_PROVIDER: 'openai' },
        'anthropic/claude-sonnet-4-5',
      ).apiKey,
    ).toBe(ANTHROPIC_SHAPED)
  })

  it('carries no environment value in any refusal', () => {
    const secret = ['never', 'printed', 'value'].join('-')
    const error = refusal(() =>
      resolve({ CLOUDFLARE_ACCOUNT_ID: secret, LOOPZERO_API_KEY: ' ' }, 'cloudflare/llama'),
    )
    expect(everythingPrinted(error)).not.toContain(secret)
  })
})
