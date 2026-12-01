import {
  CredentialNotFoundError,
  isSubscriptionRoute,
  ProviderKeyMismatchError,
  resolveAgentCredential,
  type CredentialProviderDescriptor as ProviderDescriptor,
} from 'loopzero-agents/auth'
import { parseModelId } from 'loopzero-sdk/models'
import { getProviderProfile, listProviders } from 'loopzero-sdk/providers'

import { parseThinkingLevel } from '../agent/create-agent.js'
import { customProviderOf, parseCustomProviders } from '../agent/custom-providers.js'
import { readSurfaceToken } from './bearer.js'
import { type BindEnvironment, parseListenerPort, resolveControlHost } from './bind.js'
import { LoopClawConfigError } from './errors.js'

/** The SDK's provider profile, as `loopzero-sdk/providers` returns it. */
type ProviderProfile = NonNullable<ReturnType<typeof getProviderProfile>>

/** Everything the control plane reads from its environment, read once at start. */
export interface ControlPlaneSettings {
  readonly host: string
  readonly port: number
  readonly model: string
  readonly modelKey: string
  /** `undefined` when `LOOPCLAW_CONTROL_TOKEN` is unset or empty: the control socket is then off. */
  readonly controlToken: string | undefined
  /** `undefined` when `LOOPCLAW_WEBCHAT_TOKEN` is unset or empty: `/webchat` is then off. */
  readonly webchatToken: string | undefined
}

const KEYLESS_MODEL_KEY = 'local'

/**
 * The SDK's profile of the provider a model id names (`anthropic/claude-…` names `anthropic`, the
 * `muse/` alias names `meta`), or `undefined` when the first segment is no provider the SDK knows.
 */
function routeProfileOf(model: string): ProviderProfile | undefined {
  const { provider } = parseModelId(model)
  return provider === undefined ? undefined : getProviderProfile(provider)
}

/**
 * Whether the route takes no credential at all: a model served on this machine (Ollama, LM Studio,
 * llama.cpp) or Muse (`meta/`, OC-120), which signs in through the local `muse` CLI. The SDK's
 * profile says so with `authType: 'none'`.
 */
function isKeylessRoute(profile: ProviderProfile | undefined): boolean {
  return profile?.authType === 'none'
}

/** Variable names that hold a secret, as opposed to an endpoint or an account id the profile also lists. */
const SECRET_VARIABLE = /^AWS_BEARER_TOKEN_|(_API_KEY|_KEY|_TOKEN|_SECRET)$/

/**
 * The variables that may hold the key of an API-key provider, in the profile's order. The same two
 * rules as the SDK's `resolveProviderCredential`, which is async and so cannot serve this sync
 * start: only secret-shaped names, and never another provider's primary key (openrouter lists
 * `OPENAI_API_KEY` as a compatibility fallback, and that key is OpenAI's).
 */
function routeKeyVariables(profile: ProviderProfile): string[] {
  if (profile.authType !== 'api_key') return []
  const foreign = new Set(listProviders().filter((other) => other.name !== profile.name).map((other) => other.envVars[0]))
  foreign.delete(profile.envVars[0])
  return profile.envVars.filter((name) => SECRET_VARIABLE.test(name) && !foreign.has(name))
}

/**
 * The key of the route's own provider (OC-44): `ANTHROPIC_API_KEY` for `anthropic/…`, `HF_TOKEN`
 * for `huggingface/…`. Resolved by the framework, which refuses a key whose shape belongs to
 * another vendor; that refusal names the variable and never the value.
 */
function routeKey(env: BindEnvironment, profile: ProviderProfile, variables: readonly string[]): string | undefined {
  const routeEnv = Object.fromEntries(variables.map((name) => [name, nonBlank(env[name])]))
  try {
    return resolveAgentCredential({
      env: routeEnv,
      providers: variables.map((name, priority) => ({ name: profile.name, envKey: name, priority })),
      declaredProviderEnvVar: 'LOOPCLAW_NO_PROVIDER_PIN',
    }).apiKey
  } catch (error) {
    if (error instanceof CredentialNotFoundError) return undefined
    if (error instanceof ProviderKeyMismatchError) {
      throw new LoopClawConfigError(`${error.where} does not hold a ${profile.name} key: ${error.message}`, {
        variable: error.where,
      })
    }
    throw error
  }
}

/** The default route's keys, in order; any key shape, as before (no `keyPrefix`). */
const DEFAULT_KEY_PROVIDERS: readonly ProviderDescriptor[] = [
  { name: 'loopzero', envKey: 'LOOPZERO_API_KEY', priority: 0, custom: true },
  { name: 'openrouter', envKey: 'OPENROUTER_API_KEY', priority: 1, custom: true },
]

/** The variables the shared key comes from, already read before a route's own key is looked for. */
const SHARED_KEY_VARIABLES: ReadonlySet<string> = new Set(DEFAULT_KEY_PROVIDERS.map((provider) => provider.envKey))

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/**
 * The key the SDK is given: `LOOPZERO_API_KEY`, else `OPENROUTER_API_KEY`, a blank value counting as
 * unset. The one place the precedence lives, read by the settings and by the agent factory (plan D4).
 */
export function resolveModelKey(env: BindEnvironment): string | undefined {
  try {
    // No `home`/`store`: LoopClaw does not read the credentials file. No `model`: the key never
    // depends on a prefix. The pin variable is one nobody sets, so a stray LOOPZERO_PROVIDER is inert.
    return resolveAgentCredential({
      env: {
        LOOPZERO_API_KEY: nonBlank(env.LOOPZERO_API_KEY),
        OPENROUTER_API_KEY: nonBlank(env.OPENROUTER_API_KEY),
      },
      providers: DEFAULT_KEY_PROVIDERS,
      declaredProviderEnvVar: 'LOOPCLAW_NO_PROVIDER_PIN',
    }).apiKey
  } catch (error) {
    if (error instanceof CredentialNotFoundError) return undefined
    throw error
  }
}

/**
 * The model and its key, or the refusal naming what is missing. Shared by the start and the agent
 * factory, so both refuse with the same words.
 */
function requireModelKey(env: BindEnvironment): {
  readonly model: string
  readonly modelKey: string
} {
  const model = nonBlank(env.LOOPCLAW_MODEL)
  if (model === undefined) {
    throw new LoopClawConfigError('LOOPCLAW_MODEL must name the model LoopClaw runs', {
      variable: 'LOOPCLAW_MODEL',
    })
  }
  // A model on a registered custom provider (LOOPCLAW_PROVIDERS) runs on that provider's own key.
  const custom = customProviderOf(env, model)
  if (custom !== undefined) {
    if (nonBlank(env[custom.keyEnv]) === undefined) {
      throw new LoopClawConfigError(`set ${custom.keyEnv} to the ${custom.name} provider key`, {
        variable: custom.keyEnv,
      })
    }
    // The framework chain: the custom provider's own variable, for a model carrying its prefix.
    const { apiKey } = resolveAgentCredential({
      env,
      model,
      customProviders: parseCustomProviders(env),
    })
    return { model, modelKey: apiKey }
  }
  // The ChatGPT subscription route authenticates with the stored login, so it needs no API key. 'local'
  // is the SDK's keyless sentinel: it builds the agent and never reaches a provider as a credential.
  if (isSubscriptionRoute(model))
    return { model, modelKey: resolveModelKey(env) ?? KEYLESS_MODEL_KEY }
  const profile = routeProfileOf(model)
  // A model served on this machine, or Muse, takes no key, and a cloud key is never sent to it.
  if (isKeylessRoute(profile)) return { model, modelKey: KEYLESS_MODEL_KEY }
  // LOOPZERO_API_KEY and OPENROUTER_API_KEY stay first, as documented: an OpenRouter key serves an
  // `anthropic/…` id on OpenRouter, and a key also present for the vendor must not reroute it.
  const sharedKey = resolveModelKey(env)
  if (sharedKey !== undefined) return { model, modelKey: sharedKey }
  const variables = profile === undefined ? [] : routeKeyVariables(profile).filter((name) => !SHARED_KEY_VARIABLES.has(name))
  const ownKey = profile === undefined ? undefined : routeKey(env, profile, variables)
  if (ownKey !== undefined) return { model, modelKey: ownKey }
  const [ownVariable] = variables
  if (ownVariable === undefined) {
    // `variable` names the preferred of the two; the message names both.
    throw new LoopClawConfigError('set LOOPZERO_API_KEY or OPENROUTER_API_KEY to the model key', {
      variable: 'LOOPZERO_API_KEY',
    })
  }
  throw new LoopClawConfigError(
    `set ${variables.join(' or ')} to the ${profile?.name ?? ''} key the "${model}" route needs, or LOOPZERO_API_KEY or OPENROUTER_API_KEY to a shared model key`,
    { variable: ownVariable },
  )
}

/** Several keys of one provider, which the SDK rotates between when one is throttled, out of credit or refused. */
export interface ModelKeyPool {
  readonly provider: string
  readonly keys: readonly string[]
}

/** The variable holding the extra keys of the model's provider, comma-separated (OC-47). */
export const MODEL_KEYS_VARIABLE = 'LOOPCLAW_MODEL_KEYS'

/** The extra keys `LOOPCLAW_MODEL_KEYS` names, each once, in their order. */
export function extraModelKeys(env: BindEnvironment): string[] {
  const keys = (env[MODEL_KEYS_VARIABLE] ?? '').split(',').map((key) => key.trim())
  return [...new Set(keys.filter((key) => key !== ''))]
}

/** The model key followed by the extra keys, or `undefined` when there is nothing to rotate to. */
function keyPoolOf(env: BindEnvironment, model: string, modelKey: string): ModelKeyPool | undefined {
  const extra = extraModelKeys(env).filter((key) => key !== modelKey)
  if (extra.length === 0) return undefined
  const separator = model.indexOf('/')
  if (separator <= 0) {
    throw new LoopClawConfigError(
      `${MODEL_KEYS_VARIABLE} needs a LOOPCLAW_MODEL that names its provider, as in <provider>/<model>: the keys are that provider's`,
      { variable: MODEL_KEYS_VARIABLE },
    )
  }
  return { provider: model.slice(0, separator), keys: [modelKey, ...extra] }
}

/**
 * The model and its key, or the refusal naming what is missing. Shared by the start and the agent
 * factory, so both refuse with the same words. With `LOOPCLAW_MODEL_KEYS`, also the pool the SDK
 * rotates through: the model key first, then the extra ones.
 */
export function requireModel(env: BindEnvironment): {
  readonly model: string
  readonly modelKey: string
  readonly keyPool?: ModelKeyPool
} {
  const { model, modelKey } = requireModelKey(env)
  const keyPool = keyPoolOf(env, model, modelKey)
  return keyPool === undefined ? { model, modelKey } : { model, modelKey, keyPool }
}

/**
 * Read and check the control plane's settings, in a fixed order: model, model key, port, control
 * token, WebChat token, bind address. The first bad value throws (`LoopClawConfigError` naming its variable, or
 * `LoopClawBindError`), so nothing opens on a configuration that cannot serve a turn. No message
 * contains a value: the key and the token are secrets, and the others would teach a log to hold them.
 */
export function readControlPlaneSettings(env: BindEnvironment): ControlPlaneSettings {
  const { model, modelKey } = requireModel(env)
  try {
    parseThinkingLevel(env.LOOPCLAW_THINKING)
  } catch (error) {
    throw new LoopClawConfigError(error instanceof Error ? error.message : 'LOOPCLAW_THINKING is invalid', { variable: 'LOOPCLAW_THINKING' })
  }
  const port = parseListenerPort(env.LOOPCLAW_PORT)
  const controlToken = readSurfaceToken(env, 'LOOPCLAW_CONTROL_TOKEN')
  const webchatToken = readSurfaceToken(env, 'LOOPCLAW_WEBCHAT_TOKEN')
  return { host: resolveControlHost(env), port, model, modelKey, controlToken, webchatToken }
}
