import type { CustomTool } from 'loopzero-sdk'
import { createAutoReviewTool, type AutoReviewModel } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { ToolSettings } from './tool-settings.js'

/**
 * `LOOPCLAW_AUTOREVIEW=on` (OC-125): the `/control` agent holds `autoreview`, which captures the
 * repository's changes through the session sandbox (local work, a branch against its base, or one
 * commit) and has a fresh model, with no tool and no history, review them. The tool returns the
 * findings and a status; it never edits or commits anything.
 *
 * It needs the workspace to be a git repository and the sandbox to be enforced, the same as
 * `git_diff`: without an enforced sandbox git would run its hooks and filters on the host. Either
 * missing refuses the start. Unset or `off`: no tool.
 */
export function autoReviewTools(
  env: Readonly<Record<string, string | undefined>>,
  settings: Pick<ToolSettings, 'gitRepository' | 'sandboxEnforced' | 'sandbox'>,
  review: AutoReviewModel,
): CustomTool[] {
  const value = env.LOOPCLAW_AUTOREVIEW?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return []
  if (value !== 'on') throw new LoopClawConfigError('LOOPCLAW_AUTOREVIEW must be "on" or "off"', { variable: 'LOOPCLAW_AUTOREVIEW' })
  if (!settings.gitRepository) {
    throw new LoopClawConfigError('LOOPCLAW_AUTOREVIEW=on needs the workspace to be a git repository', { variable: 'LOOPCLAW_AUTOREVIEW' })
  }
  if (!settings.sandboxEnforced) {
    throw new LoopClawConfigError(
      'LOOPCLAW_AUTOREVIEW=on needs an enforced sandbox (LOOPCLAW_SANDBOX), so git runs inside it and not on the host',
      { variable: 'LOOPCLAW_AUTOREVIEW' },
    )
  }
  return [createAutoReviewTool({ sandbox: settings.sandbox, review })]
}
