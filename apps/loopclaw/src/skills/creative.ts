import { creativeSkillsDir } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'

/**
 * `LOOPCLAW_CREATIVE_SKILLS=on` (OC-143): every agent is also offered the framework's creative
 * skills, `create-blobster`, `create-template` and `creative-project`, after the workspace and user
 * skills, so a skill folder of the same name still wins. Their scripts run through the agent's shell,
 * so only an agent that holds `shell_exec` (`LOOPCLAW_HOST_TOOLS=on`) can carry one out. Unset or
 * `off`: none. The folder ships inside `loopzero-agents`, so the single executable (`build:sea`)
 * cannot offer them.
 */
export function creativeSkillDirs(env: Readonly<Record<string, string | undefined>>): string[] {
  const value = env.LOOPCLAW_CREATIVE_SKILLS?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return []
  if (value !== 'on') {
    throw new LoopClawConfigError('LOOPCLAW_CREATIVE_SKILLS must be "on" or "off"', { variable: 'LOOPCLAW_CREATIVE_SKILLS' })
  }
  return [creativeSkillsDir()]
}
