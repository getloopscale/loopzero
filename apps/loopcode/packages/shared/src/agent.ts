import {
  CONTEXT_WINDOW_FLOOR,
  CONTEXT_WINDOW_MARGIN,
  type EffectiveContextWindow,
  resolveEffectiveContextWindow,
} from 'loopzero-agents'

import manifest from '../../../package.json' with { type: 'json' }

export const AGENT = {
  name: 'LoopCode',
  /**
   * The version the product SHOWS. Both references this repository measures itself against put it
   * on screen — Codex in its header (`>_ OpenAI Codex (v0.147.0)`), Claude Code in the top border
   * (`╭─── Claude Code v2.1.236 ───`) — and LoopCode showed it nowhere, so a user could not say
   * which build they were running without leaving the TUI.
   *
   * Read from the app's `package.json`, which `changeset version` bumps; the CLI bundle inlines it.
   */
  version: manifest.version,
  greeting:
    "Hi — I'm LoopCode, a Codex-style coding agent on loopzero-agents. Ask me anything and I'll stream a reply.",
} as const

export function modelContextWindow(opts: {
  catalogWindow?: number
  override?: number
}): EffectiveContextWindow {
  return resolveEffectiveContextWindow({
    ...(opts.catalogWindow !== undefined ? { catalog: opts.catalogWindow } : {}),
    ...(opts.override !== undefined ? { override: opts.override } : {}),
    margin: CONTEXT_WINDOW_MARGIN,
    floor: CONTEXT_WINDOW_FLOOR,
  })
}
