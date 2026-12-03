import { HostError } from '../host-error.js'

/** A speech persona or a speech text could not be read or fitted. */
export class SpeechPlanError extends HostError {
  constructor(
    code: 'malformed_personas' | 'no_provider',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'SpeechPlanError'
  }
}

/** The shortest and the longest spoken text `/tts limit` accepts, OpenClaw's bounds. */
export const SPEECH_LIMIT_RANGE = { min: 100, max: 4096 } as const

/** The spoken text limit before anyone set one, OpenClaw's default. */
export const DEFAULT_SPEECH_LIMIT = 1500

/** What one provider speaks a persona with: its voice and its model. */
export interface SpeechPersonaBinding {
  readonly voice?: string
  readonly model?: string
}

/**
 * What a persona does on a provider it has no binding for: `preserve-persona` speaks there with
 * the persona's own `voice`, `provider-defaults` with the provider's defaults, and `fail` skips that
 * provider. OpenClaw's fallback policies.
 */
export type SpeechPersonaFallback = 'preserve-persona' | 'provider-defaults' | 'fail'

/** A named way of speaking: which provider it prefers and its voice on each. OpenClaw's persona shape. */
export interface SpeechPersona {
  readonly id: string
  readonly label?: string
  readonly description?: string
  /** The provider tried first for this persona. */
  readonly provider?: string
  /** The voice used where no binding names one, under `preserve-persona`. */
  readonly voice?: string
  /** Default: `preserve-persona`. */
  readonly fallbackPolicy?: SpeechPersonaFallback
  readonly providers?: Readonly<Record<string, SpeechPersonaBinding>>
}

/** One provider to try, with the voice and model to try it with (absent: the provider's own). */
export interface SpeechAttemptPlan {
  readonly provider: string
  readonly voice?: string
  readonly model?: string
}

const FALLBACKS: ReadonlySet<unknown> = new Set<SpeechPersonaFallback>([
  'preserve-persona',
  'provider-defaults',
  'fail',
])

/** A persona or provider id: lowercase letters, digits, `-` and `_`, starting with a letter or digit. */
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

const optionalText = (value: unknown): value is string | undefined =>
  value === undefined || (typeof value === 'string' && value.trim() !== '')

function isBinding(value: unknown): value is SpeechPersonaBinding {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const body = value as Record<string, unknown>
  return (
    Object.keys(body).every((key) => key === 'voice' || key === 'model') &&
    optionalText(body.voice) &&
    optionalText(body.model)
  )
}

function personaOf(id: string, value: unknown, source: string): SpeechPersona {
  const fail = (why: string): SpeechPlanError =>
    new SpeechPlanError('malformed_personas', `${source}: persona "${id}" ${why}`)
  if (!ID.test(id)) throw fail('has an id that is not lowercase letters, digits, - and _')
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw fail('is not an object')
  }
  const body = value as Record<string, unknown>
  for (const key of ['label', 'description', 'provider', 'voice'] as const) {
    if (!optionalText(body[key])) throw fail(`has a "${key}" that is not a non-empty string`)
  }
  if (body.fallbackPolicy !== undefined && !FALLBACKS.has(body.fallbackPolicy)) {
    throw fail('has a fallbackPolicy other than preserve-persona, provider-defaults or fail')
  }
  const providers = body.providers
  if (providers !== undefined) {
    if (typeof providers !== 'object' || providers === null || Array.isArray(providers)) {
      throw fail('has "providers" that is not an object')
    }
    for (const [provider, binding] of Object.entries(providers)) {
      if (!ID.test(provider) || !isBinding(binding)) {
        throw fail(`has a binding for "${provider}" that is not {"voice"?, "model"?}`)
      }
    }
  }
  return {
    id,
    ...(body.label === undefined ? {} : { label: body.label as string }),
    ...(body.description === undefined ? {} : { description: body.description as string }),
    ...(body.provider === undefined ? {} : { provider: body.provider as string }),
    ...(body.voice === undefined ? {} : { voice: body.voice as string }),
    ...(body.fallbackPolicy === undefined
      ? {}
      : { fallbackPolicy: body.fallbackPolicy as SpeechPersonaFallback }),
    ...(providers === undefined
      ? {}
      : { providers: providers as Readonly<Record<string, SpeechPersonaBinding>> }),
  }
}

/**
 * Read speech personas from JSON text: an object of persona id to persona
 * (`{"narrator":{"label":"Narrator","provider":"openai","providers":{"openai":{"voice":"onyx"}}}}`).
 * Anything else, an unknown field of a binding or a bad id, is a `SpeechPlanError`
 * (`malformed_personas`) naming `source`, so a typo is refused at start rather than ignored.
 */
export function parseSpeechPersonas(json: string, source: string): readonly SpeechPersona[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    throw new SpeechPlanError('malformed_personas', `${source} is not JSON`, { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SpeechPlanError(
      'malformed_personas',
      `${source} is not an object of persona id to persona`,
    )
  }
  return Object.entries(parsed).map(([id, value]) => personaOf(id, value, source))
}

export interface SpeechPlanOptions {
  /** The providers that are set up, in the order tried when nothing else decides. */
  readonly providers: readonly string[]
  /** The provider an owner chose (`/tts provider <id>`); one not set up is passed over. */
  readonly preferred?: string
  readonly persona?: SpeechPersona
}

/**
 * The providers to try for one spoken text, in order, each with the voice and model to use:
 * the chosen provider, then the persona's, then the rest as set up, as OpenClaw resolves them. A
 * persona's binding gives the voice and model on its provider; on a provider it has no binding
 * for, its `fallbackPolicy` decides ({@link SpeechPersonaFallback}). An empty plan is a
 * `SpeechPlanError` (`no_provider`): nothing could speak it.
 */
export function planSpeech(options: SpeechPlanOptions): readonly SpeechAttemptPlan[] {
  const { persona } = options
  const order = [
    ...new Set(
      [options.preferred, persona?.provider, ...options.providers].filter(
        (provider): provider is string =>
          provider !== undefined && options.providers.includes(provider),
      ),
    ),
  ]
  const plan = order.flatMap((provider): SpeechAttemptPlan[] => {
    if (persona === undefined) return [{ provider }]
    const binding = persona.providers?.[provider]
    if (binding !== undefined) return [{ provider, ...binding }]
    switch (persona.fallbackPolicy ?? 'preserve-persona') {
      case 'fail':
        return []
      case 'provider-defaults':
        return [{ provider }]
      case 'preserve-persona':
        return [{ provider, ...(persona.voice === undefined ? {} : { voice: persona.voice }) }]
    }
  })
  if (plan.length === 0) {
    throw new SpeechPlanError(
      'no_provider',
      persona === undefined
        ? 'no speech provider is set up'
        : `persona "${persona.id}" has no binding for any speech provider set up (${options.providers.join(', ') || 'none'}), and its fallbackPolicy is fail`,
    )
  }
  return plan
}

/** The prompt that asks a model to shorten a text to about `limit` characters for speech. */
export function speechSummaryPrompt(text: string, limit: number): string {
  return [
    `Summarize the text below to approximately ${String(limit)} characters, to be read aloud.`,
    'Keep its meaning, its language and its key facts; write plain sentences with no markdown,',
    'no lists and no preamble. Reply with the summary alone.',
    '',
    text,
  ].join('\n')
}

/** How a text was fitted to the spoken limit. */
export type FittedSpeech =
  | { readonly text: string; readonly fitted: 'as_is' }
  | { readonly text: string; readonly fitted: 'summarized' }
  | { readonly text: string; readonly fitted: 'truncated'; readonly reason: string }

export interface FitSpeechOptions {
  readonly limit: number
  /** Summarize a longer text (`/tts summary on`) rather than cut it. */
  readonly summarize: boolean
  /** Ask a model for the answer to a prompt; needed for `summarize`. */
  readonly summarizer?: (prompt: string) => Promise<string>
}

const truncate = (text: string, limit: number): string => `${text.slice(0, limit - 3).trimEnd()}...`

/**
 * `text` fitted to `limit` characters for speech, the way OpenClaw fits it: a text within the limit
 * as it is; a longer one summarized by a model when `summarize` is on, and cut to the limit with
 * `...` when it is off. A summary that fails or comes back empty falls back to the cut, and the
 * result says why (`reason`), so a caller can report it; a summary still over the limit is cut too.
 */
export async function fitSpeechText(
  text: string,
  options: FitSpeechOptions,
): Promise<FittedSpeech> {
  const { limit } = options
  if (text.length <= limit) return { text, fitted: 'as_is' }
  if (!options.summarize)
    return { text: truncate(text, limit), fitted: 'truncated', reason: 'summary off' }
  if (options.summarizer === undefined) {
    return { text: truncate(text, limit), fitted: 'truncated', reason: 'no summarizer' }
  }
  let summary: string
  try {
    summary = (await options.summarizer(speechSummaryPrompt(text, limit))).trim()
  } catch (error) {
    return {
      text: truncate(text, limit),
      fitted: 'truncated',
      reason: `summary failed: ${error instanceof Error ? error.name : 'unknown error'}`,
    }
  }
  if (summary === '')
    return { text: truncate(text, limit), fitted: 'truncated', reason: 'empty summary' }
  if (summary.length > limit) {
    return { text: truncate(summary, limit), fitted: 'truncated', reason: 'summary over the limit' }
  }
  return { text: summary, fitted: 'summarized' }
}
