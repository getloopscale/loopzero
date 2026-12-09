/** OpenRouter's public model list, which names each model's `context_length`; it needs no key. */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'
/** How long one read of the list is kept. */
const KEEP_MS = 6 * 60 * 60 * 1000
/** How long the read may take before the page goes without the windows. */
const TIMEOUT_MS = 3000
const PREFIX = 'openrouter/'

export interface ContextWindowsOptions {
  readonly fetch?: typeof fetch
  readonly write: (line: string) => void
  readonly now?: () => number
}

/**
 * The context window of the models the composer offers (getloopscale/loopzero#56), so the page can
 * show how much of it a chat uses. Known only for `openrouter/<id>` models, from OpenRouter's model
 * list; a read that fails is written once per attempt and leaves the windows out until the next one.
 */
export function createContextWindows(
  options: ContextWindowsOptions,
): (models: readonly string[]) => Promise<Record<string, number>> {
  const get = options.fetch ?? fetch
  const now = options.now ?? Date.now
  let held: { readonly at: number; readonly windows: ReadonlyMap<string, number> } | undefined
  const read = async (): Promise<ReadonlyMap<string, number>> => {
    if (held !== undefined && now() - held.at < KEEP_MS) return held.windows
    try {
      const response = await get(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
      const body = (await response.json()) as {
        data?: { id?: unknown; context_length?: unknown }[]
      }
      const windows = new Map<string, number>()
      for (const entry of body.data ?? []) {
        if (
          typeof entry.id === 'string' &&
          typeof entry.context_length === 'number' &&
          entry.context_length > 0
        )
          windows.set(entry.id, entry.context_length)
      }
      held = { at: now(), windows }
      return windows
    } catch (error) {
      options.write(
        `webchat: the context windows of OpenRouter's models were not read (${error instanceof Error ? error.message : String(error)}); the composer shows tokens used without the window`,
      )
      // Kept empty for the same period, so a provider that is down is not asked on every page load.
      held = { at: now(), windows: new Map() }
      return held.windows
    }
  }
  return async (models) => {
    if (!models.some((model) => model.startsWith(PREFIX))) return {}
    const windows = await read()
    const known: Record<string, number> = {}
    for (const model of models) {
      const window = model.startsWith(PREFIX) ? windows.get(model.slice(PREFIX.length)) : undefined
      if (window !== undefined) known[model] = window
    }
    return known
  }
}
