import {
  KeyPoolProviderError,
  modelKeyPool,
  resolveRouteCredential,
  resolveSharedModelKey,
  RouteCredentialMissingError,
  RouteKeyMismatchError,
  splitKeyList,
  type ModelKeyPool,
} from 'loopzero-agents/auth'

import { readCatalogSearch } from '../agent/catalog-search.js'
import { parseThinkingLevel } from '../agent/create-agent.js'
import { parseCustomProviders } from '../agent/custom-providers.js'
import { readSurfaceToken } from './bearer.js'
import { type BindEnvironment, parseListenerPort, resolveControlHost } from './bind.js'
import { LoopClawConfigError } from './errors.js'

export type { ModelKeyPool } from 'loopzero-agents/auth'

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

/** The variables the shared model key comes from, in order (plan D4). */
const SHARED_KEY_VARIABLES = ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'] as const

/**
 * The key the SDK is given: `LOOPZERO_API_KEY`, else `OPENROUTER_API_KEY`, a blank value counting as
 * unset. The one place the precedence lives, read by the settings and by the agent factory (plan D4).
 */
export function resolveModelKey(env: BindEnvironment): string | undefined {
  return resolveSharedModelKey({ env, sharedKeyVariables: SHARED_KEY_VARIABLES })
}

/** A framework refusal as the app's `LoopClawConfigError`, same message and variable; anything else unchanged. */
function asConfigError(error: unknown): unknown {
  if (error instanceof RouteCredentialMissingError || error instanceof RouteKeyMismatchError || error instanceof KeyPoolProviderError) {
    return new LoopClawConfigError(error.message, { variable: error.variable })
  }
  return error
}

/**
 * The model and its key, or the refusal naming what is missing. The route rules (custom provider,
 * subscription, keyless, shared key, the provider's own key, OC-44) are the framework's
 * `resolveRouteCredential`.
 */
function requireModelKey(env: BindEnvironment): {
  readonly model: string
  readonly modelKey: string
  /** `shared`: `LOOPZERO_API_KEY` or `OPENROUTER_API_KEY`, which reach the model through OpenRouter. */
  readonly origin: string
} {
  const value = env.LOOPCLAW_MODEL?.trim()
  if (value === undefined || value === '') {
    throw new LoopClawConfigError('LOOPCLAW_MODEL must name the model LoopClaw runs', {
      variable: 'LOOPCLAW_MODEL',
    })
  }
  // A model on a registered custom provider (LOOPCLAW_PROVIDERS) runs on that provider's own key.
  const customProviders = parseCustomProviders(env)
  try {
    const { apiKey, origin } = resolveRouteCredential({ env, model: value, sharedKeyVariables: SHARED_KEY_VARIABLES, customProviders })
    return { model: value, modelKey: apiKey, origin }
  } catch (error) {
    throw asConfigError(error)
  }
}

/**
 * The model, its key and where the key came from, for `loopclaw doctor` to test the key against the
 * provider it belongs to (getloopscale/loopzero#59). Throws as `requireModel` does.
 */
export function modelCredential(env: BindEnvironment): { readonly model: string; readonly modelKey: string; readonly origin: string } {
  return requireModelKey(env)
}

/** The variable holding the extra keys of the model's provider, comma-separated (OC-47). */
export const MODEL_KEYS_VARIABLE = 'LOOPCLAW_MODEL_KEYS'

/** The extra keys `LOOPCLAW_MODEL_KEYS` names, each once, in their order. */
export function extraModelKeys(env: BindEnvironment): string[] {
  return splitKeyList(env[MODEL_KEYS_VARIABLE])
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
  let keyPool: ModelKeyPool | undefined
  try {
    keyPool = modelKeyPool({ model, apiKey: modelKey, extraKeys: extraModelKeys(env), keysVariable: MODEL_KEYS_VARIABLE, modelVariable: 'LOOPCLAW_MODEL' })
  } catch (error) {
    throw asConfigError(error)
  }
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
  // Read again by every agent factory; here so the start and `doctor` refuse a bad value up front.
  readCatalogSearch(env)
  const port = parseListenerPort(env.LOOPCLAW_PORT)
  const controlToken = readSurfaceToken(env, 'LOOPCLAW_CONTROL_TOKEN')
  const webchatToken = readSurfaceToken(env, 'LOOPCLAW_WEBCHAT_TOKEN')
  return { host: resolveControlHost(env), port, model, modelKey, controlToken, webchatToken }
}
