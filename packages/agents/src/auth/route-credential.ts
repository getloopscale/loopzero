import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { parseModelId } from 'loopzero-sdk/models'
import { getProviderProfile, listProviders } from 'loopzero-sdk/providers'

import { isSubscriptionRoute } from './model-route.js'
import {
  CredentialNotFoundError,
  ProviderKeyMismatchError,
  resolveAgentCredential,
  type CustomProviderConfig,
  type ProviderDescriptor,
} from './resolve-credential.js'

/**
 * "Which key does this model route run on?" for an app that reads its model from the environment.
 *
 * {@link resolveAgentCredential} answers "which credential do I use?" over a provider table the app
 * states. A route-driven app asks a narrower question first: given `<provider>/<model>`, is the
 * route keyless, a subscription login, a registered custom endpoint, or a cloud vendor whose own
 * key variable (`ANTHROPIC_API_KEY`, `HF_TOKEN`) should be read when no shared key is set? That
 * chain is mechanism; which variables hold the shared key stays the app's policy and is a parameter.
 */

/**
 * The key handed to the SDK for a route that takes no credential (a model on this machine, Muse, or
 * the subscription route without a shared key). The SDK builds the agent with it and never sends it
 * to a provider as a credential.
 */
export const KEYLESS_MODEL_KEY = 'local'

/** The SDK's provider profile, as `loopzero-sdk/providers` returns it. */
type ProviderProfile = NonNullable<ReturnType<typeof getProviderProfile>>

/** Where a route's key came from. */
export type RouteCredentialOrigin = 'custom' | 'subscription' | 'keyless' | 'shared' | 'route'

/** The key a route runs on, and which rule picked it. */
export interface RouteCredential {
  readonly apiKey: string
  readonly origin: RouteCredentialOrigin
}

/** The input of {@link resolveRouteCredential}. */
export interface RouteCredentialInput {
  readonly env: Readonly<Record<string, string | undefined>>
  /** The model id, `<provider>/<model>`, already checked to be non-blank by the caller. */
  readonly model: string
  /**
   * The variables a shared model key is read from, most preferred first (`LOOPZERO_API_KEY`,
   * `OPENROUTER_API_KEY`). A shared key wins over a route's own key, accepts any key shape, and a
   * blank value counts as unset.
   */
  readonly sharedKeyVariables: readonly [string, ...string[]]
  /** Registered OpenAI-compatible endpoints; a model with a `<name>/` prefix runs on that endpoint's key. */
  readonly customProviders?: readonly CustomProviderConfig[]
}

/**
 * No key was found for the route. `variable` names the preferred variable to set and `variables`
 * every one the message names; neither the message nor any field holds a value from the environment.
 */
export class RouteCredentialMissingError extends LoopZeroAgentError {
  override readonly name = 'RouteCredentialMissingError'

  constructor(
    message: string,
    readonly variable: string,
    readonly variables: readonly string[],
  ) {
    super(message)
  }
}

/**
 * The route's own key variable holds a key whose shape belongs to another vendor. Names the
 * variable and the provider, never the key.
 */
export class RouteKeyMismatchError extends LoopZeroAgentError {
  override readonly name = 'RouteKeyMismatchError'

  constructor(
    readonly variable: string,
    readonly provider: string,
    detail: string,
  ) {
    super(`${variable} does not hold a ${provider} key: ${detail}`)
  }
}

/**
 * A pin variable no app sets, so a stray `LOOPZERO_PROVIDER` never redirects the shared or the route
 * key. The `custom` branch keeps the default pin, as `resolveAgentCredential` documents.
 */
const UNPINNED = 'LOOPZERO_ROUTE_CREDENTIAL_NO_PIN'

/** Variable names that hold a secret, as opposed to an endpoint or an account id the profile also lists. */
const SECRET_VARIABLE = /^AWS_BEARER_TOKEN_|(_API_KEY|_KEY|_TOKEN|_SECRET)$/

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/**
 * The shared model key: the first of `sharedKeyVariables` that holds a non-blank value, trimmed, or
 * `undefined` when none does. Any key shape is accepted, since a shared key may serve any route.
 */
export function resolveSharedModelKey(input: {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly sharedKeyVariables: readonly string[]
}): string | undefined {
  // The names only label provenance, which this answer drops; `custom` turns off the key-shape check.
  const providers: ProviderDescriptor[] = input.sharedKeyVariables.map((envKey, priority) => ({
    name: `shared-${String(priority)}`,
    envKey,
    priority,
    custom: true,
  }))
  try {
    return resolveAgentCredential({
      env: Object.fromEntries(
        input.sharedKeyVariables.map((name) => [name, nonBlank(input.env[name])]),
      ),
      providers,
      declaredProviderEnvVar: UNPINNED,
    }).apiKey
  } catch (error) {
    if (error instanceof CredentialNotFoundError) return undefined
    throw error
  }
}

/**
 * The SDK's profile of the provider a model id names (`anthropic/claude-…` names `anthropic`, the
 * `muse/` alias names `meta`), or `undefined` when the first segment is no provider the SDK knows.
 */
function routeProfileOf(model: string): ProviderProfile | undefined {
  const { provider } = parseModelId(model)
  return provider === undefined ? undefined : getProviderProfile(provider)
}

/**
 * The variables that may hold the key of an API-key provider, in the profile's order: only
 * secret-shaped names, and never another provider's primary key (openrouter lists `OPENAI_API_KEY`
 * as a compatibility fallback, and that key is OpenAI's).
 */
function routeKeyVariables(profile: ProviderProfile): string[] {
  if (profile.authType !== 'api_key') return []
  const foreign = new Set(
    listProviders()
      .filter((other) => other.name !== profile.name)
      .map((other) => other.envVars[0]),
  )
  foreign.delete(profile.envVars[0])
  return profile.envVars.filter((name) => SECRET_VARIABLE.test(name) && !foreign.has(name))
}

/**
 * The route provider's own key, refusing a key whose shape belongs to another vendor.
 *
 * @throws RouteKeyMismatchError naming the variable, never the value.
 */
function ownRouteKey(
  env: Readonly<Record<string, string | undefined>>,
  profile: ProviderProfile,
  variables: readonly string[],
): string | undefined {
  try {
    return resolveAgentCredential({
      env: Object.fromEntries(variables.map((name) => [name, nonBlank(env[name])])),
      providers: variables.map((name, priority) => ({
        name: profile.name,
        envKey: name,
        priority,
      })),
      declaredProviderEnvVar: UNPINNED,
    }).apiKey
  } catch (error) {
    if (error instanceof CredentialNotFoundError) return undefined
    if (error instanceof ProviderKeyMismatchError) {
      throw new RouteKeyMismatchError(error.where, profile.name, error.message)
    }
    throw error
  }
}

/**
 * The key a model route runs on, in this order:
 *
 * 1. a model on a registered custom provider runs on that provider's own variable;
 * 2. the ChatGPT subscription route runs on the stored login, so it takes the shared key when one
 *    is set and {@link KEYLESS_MODEL_KEY} otherwise;
 * 3. a route the SDK profiles as keyless (Ollama, LM Studio, llama.cpp, Muse) takes
 *    {@link KEYLESS_MODEL_KEY}, and a cloud key is never sent to it;
 * 4. the shared key, when set, so an OpenRouter key serves an `anthropic/…` id on OpenRouter;
 * 5. the route provider's own key variables, in the SDK profile's order.
 *
 * @throws RouteCredentialMissingError naming the variables to set.
 * @throws RouteKeyMismatchError when the route's own variable holds another vendor's key.
 */
export function resolveRouteCredential(input: RouteCredentialInput): RouteCredential {
  const { env, model, sharedKeyVariables } = input
  const custom = (input.customProviders ?? []).find((provider) =>
    model.startsWith(`${provider.name}/`),
  )
  if (custom !== undefined) {
    if (nonBlank(env[custom.keyEnv]) === undefined) {
      throw new RouteCredentialMissingError(
        `set ${custom.keyEnv} to the ${custom.name} provider key`,
        custom.keyEnv,
        [custom.keyEnv],
      )
    }
    const { apiKey } = resolveAgentCredential({
      env,
      model,
      customProviders: input.customProviders ?? [],
    })
    return { apiKey, origin: 'custom' }
  }
  if (isSubscriptionRoute(model)) {
    const shared = resolveSharedModelKey({ env, sharedKeyVariables })
    return { apiKey: shared ?? KEYLESS_MODEL_KEY, origin: 'subscription' }
  }
  const profile = routeProfileOf(model)
  if (profile?.authType === 'none') return { apiKey: KEYLESS_MODEL_KEY, origin: 'keyless' }
  const sharedKey = resolveSharedModelKey({ env, sharedKeyVariables })
  if (sharedKey !== undefined) return { apiKey: sharedKey, origin: 'shared' }
  const shared = new Set(sharedKeyVariables)
  const variables =
    profile === undefined ? [] : routeKeyVariables(profile).filter((name) => !shared.has(name))
  const sharedList = sharedKeyVariables.join(' or ')
  // A provider the SDK does not know, or one with no key variable of its own: only a shared key serves it.
  if (profile === undefined || variables.length === 0) {
    throw new RouteCredentialMissingError(
      `set ${sharedList} to the model key`,
      sharedKeyVariables[0],
      [...sharedKeyVariables],
    )
  }
  const ownKey = ownRouteKey(env, profile, variables)
  if (ownKey !== undefined) return { apiKey: ownKey, origin: 'route' }
  throw new RouteCredentialMissingError(
    `set ${variables.join(' or ')} to the ${profile.name} key the "${model}" route needs, or ${sharedList} to a shared model key`,
    variables[0],
    [...variables, ...sharedKeyVariables],
  )
}
