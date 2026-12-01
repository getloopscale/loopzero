/** What a recommended model is suggested for. Editorial: a curator's call, not a benchmark. */
export type ModelPurpose =
  | 'general'
  | 'agent'
  | 'coding'
  | 'reasoning'
  | 'vision'
  | 'fast'
  | 'low-cost'

/** One entry of the recommended list. */
export interface RecommendedModel {
  /** The provider as `loopzero-sdk` names it (`anthropic`, `openai`, `google`, ...). */
  readonly provider: string
  /** The model id at that provider. */
  readonly model: string
  /** `<provider>/<model>`: the key `getModelInfo` of `loopzero-sdk/models` knows the model by. */
  readonly id: string
  /** The same model on OpenRouter, without the `openrouter/` prefix. */
  readonly openrouter: string
  /** A short human name. */
  readonly label: string
  /** What it is suggested for, most fitting first. */
  readonly recommendedFor: readonly ModelPurpose[]
}

/** The day the list below was last curated (ISO date). */
export const RECOMMENDED_MODELS_CURATED_ON = '2026-12-01'

const entry = (
  provider: string,
  model: string,
  openrouter: string,
  label: string,
  recommendedFor: readonly ModelPurpose[],
): RecommendedModel => ({
  provider,
  model,
  id: `${provider}/${model}`,
  openrouter,
  label,
  recommendedFor,
})

/**
 * The recommended models, best first: the list onboarding and model pickers show before every other
 * model. Hand-curated, like OpenClaw's `scripts/lib/recommended-models.json`.
 *
 * Sources, read on 2026-12-01:
 * - every `id` is a model of the catalog vendored in `loopzero-sdk` 0.1.2 (`getModelInfo(id)` is
 *   defined; `tests/models/recommended-models.test.ts` checks it), so no id here is invented;
 * - every `openrouter` id was listed by OpenRouter's public model index,
 *   https://openrouter.ai/api/v1/models, fetched on the same day.
 *
 * The SDK catalog bounds the list: a newer model joins it once the SDK catalog has it.
 */
export const RECOMMENDED_MODELS: readonly RecommendedModel[] = [
  entry('anthropic', 'claude-sonnet-4-6', 'anthropic/claude-sonnet-4.6', 'Claude Sonnet 4.6', [
    'agent',
    'coding',
    'general',
  ]),
  entry('anthropic', 'claude-opus-4-7', 'anthropic/claude-opus-4.7', 'Claude Opus 4.7', [
    'reasoning',
    'coding',
    'agent',
  ]),
  entry('openai', 'gpt-5.4', 'openai/gpt-5.4', 'GPT-5.4', ['general', 'reasoning', 'agent']),
  entry('google', 'gemini-2.5-pro', 'google/gemini-2.5-pro', 'Gemini 2.5 Pro', [
    'reasoning',
    'vision',
    'general',
  ]),
  entry('openai', 'gpt-5.4-mini', 'openai/gpt-5.4-mini', 'GPT-5.4 mini', [
    'fast',
    'low-cost',
    'general',
  ]),
  entry(
    'anthropic',
    'claude-haiku-4-5-20251001',
    'anthropic/claude-haiku-4.5',
    'Claude Haiku 4.5',
    ['fast', 'agent'],
  ),
  entry(
    'google',
    'gemini-2.5-flash-lite',
    'google/gemini-2.5-flash-lite',
    'Gemini 2.5 Flash-Lite',
    ['low-cost', 'fast'],
  ),
  entry('deepseek', 'deepseek-v4-flash', 'deepseek/deepseek-v4-flash', 'DeepSeek V4 Flash', [
    'low-cost',
    'coding',
  ]),
  entry('zhipu', 'glm-4.7-flash', 'z-ai/glm-4.7-flash', 'GLM-4.7-Flash', ['low-cost', 'fast']),
]

/** How an app names a model: straight to the provider, or through OpenRouter (`openrouter/<id>`). */
export type ModelRoute = 'direct' | 'openrouter'

/** The model string an app passes to the SDK for `model` on `route`. */
export function modelReference(model: RecommendedModel, route: ModelRoute): string {
  return route === 'openrouter' ? `openrouter/${model.openrouter}` : model.id
}

/** One line per recommended model, best first: `openrouter/anthropic/claude-sonnet-4.6  Claude Sonnet 4.6 (agent, coding, general)`. */
export function describeRecommendedModels(
  route: ModelRoute,
  limit = RECOMMENDED_MODELS.length,
): string[] {
  return RECOMMENDED_MODELS.slice(0, limit).map(
    (model) =>
      `${modelReference(model, route)}  ${model.label} (${model.recommendedFor.join(', ')})`,
  )
}
