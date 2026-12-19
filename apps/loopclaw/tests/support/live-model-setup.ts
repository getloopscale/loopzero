/**
 * CI hands the live and container checks an OpenRouter API model id (`google/gemini-2.5-flash`)
 * and only an OpenRouter key. The SDK reads a bare `google/` prefix as the Google provider and
 * sends the OpenRouter key to Google, which refuses it. The `openrouter/` prefix routes it. Local
 * runs keep the model the developer chose, since their key may be a direct provider's. A ChatGPT
 * subscription id (`openai-chatgpt/<model>`), which the live jobs run on, is the SDK's own route
 * and is kept.
 */
export function normalizeCiLiveModel(env: Record<string, string | undefined>): void {
  const live = env.LOOPCLAW_LIVE === '1' || env.LOOPCLAW_CONTAINER === '1'
  if (env.GITHUB_ACTIONS !== 'true' || !live) return
  const model = (env.LOOPCLAW_MODEL ?? '').trim()
  if (model === '' || model.startsWith('openrouter/') || model.startsWith('openai-chatgpt/')) return
  env.LOOPCLAW_MODEL = `openrouter/${model}`
}

normalizeCiLiveModel(process.env)
