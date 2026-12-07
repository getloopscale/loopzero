/** What `modelInUse` reads: the session's own choice, and the configured label behind it. */
export interface ModelSource {
  sessionModel: () => string | undefined
  cfg: () => { modelLabel: string }
}

/**
 * The model the session runs on: the one `/model` chose, else the configured one, which already
 * folds in `LOOPCODE_MODEL`. The banner, the footer and the terminal title all read it here, so no
 * surface can name another model. The banner used to print a constant and showed `gpt-5.6-terra`
 * while the footer showed the model in use (getloopscale/loopzero#8).
 */
export function modelInUse(session: ModelSource): string {
  return session.sessionModel() ?? session.cfg().modelLabel
}
