import { LoopClawConfigError } from '../control-plane/errors.js'

const VARIABLE = 'LOOPCLAW_FAST_MODEL'

/** The provider segment of `<provider>/<model>`, or `undefined` when the id names none. */
function providerOf(model: string): string | undefined {
  const slash = model.indexOf('/')
  return slash > 0 ? model.slice(0, slash) : undefined
}

/**
 * `LOOPCLAW_FAST_MODEL`: the second model `/fast` switches a chat to, or `undefined` when unset.
 * A turn on it is sent on the session's own agent with the SDK's per-send `model`, so it runs on
 * the key of `LOOPCLAW_MODEL`; a model of another provider would reach that provider with the wrong
 * key, so it must share `LOOPCLAW_MODEL`'s `<provider>/` segment, or the start is refused.
 */
export function readFastModel(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const fast = env[VARIABLE]?.trim()
  if (fast === undefined || fast === '') return undefined
  const provider = providerOf(fast)
  if (provider === undefined || provider !== providerOf(env.LOOPCLAW_MODEL?.trim() ?? '')) {
    throw new LoopClawConfigError(
      `${VARIABLE} must name a model of the same provider as LOOPCLAW_MODEL, as in <provider>/<model>: it runs on the same key`,
      { variable: VARIABLE },
    )
  }
  return fast
}

/**
 * The providers whose requests the SDK sends with `serviceTier: "priority"`: `service_tier` on
 * openai, openrouter, gemini and google, `speed: "fast"` on anthropic (the `ModelSelection.serviceTier`
 * documentation of loopzero-sdk 0.2.1). On any other provider the SDK refuses the run, so fast mode
 * there is only the fast model, when one is set.
 */
const PRIORITY_TIER_PROVIDERS: ReadonlySet<string> = new Set(['openai', 'openrouter', 'gemini', 'google', 'anthropic'])

/**
 * What `/fast` switches a chat to (OC-105): the provider's priority tier on the chat's own model, as
 * OpenClaw's fast mode does, and the `LOOPCLAW_FAST_MODEL` model when one is set. `undefined` when
 * the provider has no fast tier and no fast model is set.
 */
export function readFastMode(
  env: Readonly<Record<string, string | undefined>>,
): { readonly model?: string; readonly serviceTier?: 'priority' } | undefined {
  const model = readFastModel(env)
  const provider = providerOf(env.LOOPCLAW_MODEL?.trim() ?? '')
  const tiered = provider !== undefined && PRIORITY_TIER_PROVIDERS.has(provider)
  if (model === undefined && !tiered) return undefined
  return { ...(model === undefined ? {} : { model }), ...(tiered ? { serviceTier: 'priority' as const } : {}) }
}
