/**
 * Shared agent metadata — the single source of truth for branding used across every layer (the agent's
 * instructions, the server, and each frontend surface). `shared/` holds code that is imported by more
 * than one layer; keeping this here means the greeting and name are defined ONCE instead of
 * being copy-pasted into `app/`, `tui/`, and `frontend/`. The model is not here: every surface names
 * the one the agent reports for each reply (`shared/model-label.ts`).
 */
export const AGENT = {
  /** Display name shown in the UI header and available to the agent's persona. */
  name: 'LoopZero agent',
  /**
   * The model's context-window size in tokens — the denominator the TUI status bar renders the current
   * turn's input tokens against (`used/limit`). A model property, not a usage measurement: set it to your
   * model's real window when you change the model in `agents/chat.ts` (gpt-4o-mini = 128k; Claude 3.5/4 = 200k; gpt-4o = 128k).
   */
  contextWindow: 128_000,
  /** The agent's opening line, shown before the first user turn so the conversation starts warm. */
  greeting: "Hi, I'm your LoopZero agent. Ask me anything.",
} as const
