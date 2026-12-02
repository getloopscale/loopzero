import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** Several keys of one provider, which the SDK rotates between when one is throttled, out of credit or refused. */
export interface ModelKeyPool {
  readonly provider: string
  readonly keys: readonly string[]
}

/**
 * Extra keys were given for a model id that names no provider, so there is no provider to pool them
 * under. Names the two variables, never a key.
 */
export class KeyPoolProviderError extends LoopZeroAgentError {
  override readonly name = 'KeyPoolProviderError'

  constructor(
    readonly variable: string,
    modelVariable: string,
  ) {
    super(
      `${variable} needs a ${modelVariable} that names its provider, as in <provider>/<model>: the keys are that provider's`,
    )
  }
}

/** The keys a comma-separated list names, trimmed, blanks dropped, each once, in their order. */
export function splitKeyList(value: string | undefined): string[] {
  const keys = (value ?? '').split(',').map((key) => key.trim())
  return [...new Set(keys.filter((key) => key !== ''))]
}

/** The input of {@link modelKeyPool}. */
export interface ModelKeyPoolInput {
  /** The model id; its text before the first `/` is the provider the keys belong to. */
  readonly model: string
  /** The key the model already runs on; it heads the pool. */
  readonly apiKey: string
  readonly extraKeys: readonly string[]
  /** The variable the extra keys came from, named by the refusal. */
  readonly keysVariable: string
  /** The variable the model id came from, named by the refusal. */
  readonly modelVariable: string
}

/**
 * The pool the SDK rotates through: the model's key first, then the extra keys other than it.
 * `undefined` when no extra key differs from the model's, so there is nothing to rotate to.
 *
 * @throws KeyPoolProviderError when there are extra keys and the model id names no provider.
 */
export function modelKeyPool(input: ModelKeyPoolInput): ModelKeyPool | undefined {
  const extra = input.extraKeys.filter((key) => key !== input.apiKey)
  if (extra.length === 0) return undefined
  const separator = input.model.indexOf('/')
  if (separator <= 0) throw new KeyPoolProviderError(input.keysVariable, input.modelVariable)
  return { provider: input.model.slice(0, separator), keys: [input.apiKey, ...extra] }
}

/** The credential fields of the SDK's agent options. */
export interface SdkCredentialOptions {
  readonly apiKey?: string
  readonly providers?: { routes: never[]; apiKeys: Record<string, string[]> }
}

/**
 * The credential as the SDK's agent options take it: the pool under `providers.apiKeys` when there
 * is one, the single key otherwise, and nothing when neither is given. Never both, which the SDK
 * refuses.
 */
export function sdkCredentialOptions(
  apiKey: string | undefined,
  keyPool: ModelKeyPool | undefined,
): SdkCredentialOptions {
  if (keyPool !== undefined)
    return { providers: { routes: [], apiKeys: { [keyPool.provider]: [...keyPool.keys] } } }
  return apiKey === undefined ? {} : { apiKey }
}
