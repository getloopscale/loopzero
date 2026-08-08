import {
  CONTEXT_WINDOW_FLOOR,
  CONTEXT_WINDOW_MARGIN,
  type EffectiveContextWindow,
  resolveEffectiveContextWindow,
} from '@getloopscale/loopzero-agents'

export const AGENT = {
  name: 'LoopCode',
  model: 'gpt-5.4',
  greeting:
    "Hi — I'm LoopCode, a Codex-style coding agent on @getloopscale/loopzero-agents. Ask me anything and I'll stream a reply.",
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
