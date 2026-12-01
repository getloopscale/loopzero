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
