import { Provider } from 'loopzero-sdk'

import { modelReference, RECOMMENDED_MODELS } from '../models/index.js'

/** The providers whose key a person can paste, and the variable the SDK reads it from. */
export const KEY_VARIABLES = {
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
} as const
export type KeyProvider = keyof typeof KEY_VARIABLES
export const KEY_PROVIDERS = Object.keys(KEY_VARIABLES) as KeyProvider[]

export const isKeyProvider = (name: string | undefined): name is KeyProvider =>
  name !== undefined && Object.hasOwn(KEY_VARIABLES, name)

/** The provider of `openrouter/openai/gpt-5.4` is `openrouter`. */
export const providerOf = (model: string): string => model.slice(0, Math.max(0, model.indexOf('/')))

/** The cheapest model of the ChatGPT plan. */
export const CHATGPT_DEFAULT = 'openai-chatgpt/gpt-6-luna'

/** Picks a free model at each request, so it answers to an account that never paid. */
export const OPENROUTER_FREE = 'openrouter/openrouter/free'

/** A model the owner can choose. */
export interface ConnectedModel {
  /** As the SDK takes it: `openrouter/openai/gpt-5.4`. */
  readonly id: string
  readonly label: string
  /** What it runs on, to show next to the name. */
  readonly from: string
}

export function chatGptModels(): ConnectedModel[] {
  const plan = Provider.builtins().flatMap((one) =>
    one.kind === 'model-provider' && one.profile.name === 'openai-chatgpt' ? [one.profile] : [],
  )
  return (plan[0]?.fallbackModels ?? []).map((id) => ({
    id,
    label: id.slice(id.indexOf('/') + 1),
    from: 'ChatGPT plan',
  }))
}

export function modelsOf(provider: KeyProvider): ConnectedModel[] {
  if (provider === 'openrouter') {
    const recommended = RECOMMENDED_MODELS.map((one) => ({
      id: modelReference(one, 'openrouter'),
      label: one.label,
      from: 'OpenRouter',
    }))
    return [...recommended, { id: OPENROUTER_FREE, label: 'Free models', from: 'OpenRouter' }]
  }
  return RECOMMENDED_MODELS.filter((one) => one.provider === provider).map((one) => ({
    id: modelReference(one, 'direct'),
    label: one.label,
    from: provider === 'openai' ? 'OpenAI' : 'Anthropic',
  }))
}
