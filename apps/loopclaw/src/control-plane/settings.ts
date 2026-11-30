import {
  CredentialNotFoundError,
  isSubscriptionRoute,
  resolveAgentCredential,
  type CredentialProviderDescriptor as ProviderDescriptor,
} from 'loopzero-agents/auth'

import { parseThinkingLevel } from '../agent/create-agent.js'
import { customProviderOf, parseCustomProviders } from '../agent/custom-providers.js'
import { readSurfaceToken } from './bearer.js'
import { type BindEnvironment, parseListenerPort, resolveControlHost } from './bind.js'
import { LoopClawConfigError } from './errors.js'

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

/** The default route's keys, in order; any key shape, as before (no `keyPrefix`). */
const DEFAULT_KEY_PROVIDERS: readonly ProviderDescriptor[] = [
  { name: 'loopzero', envKey: 'LOOPZERO_API_KEY', priority: 0, custom: true },
  { name: 'openrouter', envKey: 'OPENROUTER_API_KEY', priority: 1, custom: true },
]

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
export function requireModel(env: BindEnvironment): {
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
  const modelKey = resolveModelKey(env)
  if (modelKey === undefined) {
    // `variable` names the preferred of the two; the message names both.
    throw new LoopClawConfigError('set LOOPZERO_API_KEY or OPENROUTER_API_KEY to the model key', {
      variable: 'LOOPZERO_API_KEY',
    })
  }
  return { model, modelKey }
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
