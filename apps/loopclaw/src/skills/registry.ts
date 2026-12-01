import { assistantSkills } from 'loopzero-agents/tools'
import type { InlineSkill } from 'loopzero-sdk'

/**
 * LoopClaw's own skills: the assistant set of `loopzero-agents`. They are inline, not SKILL.md
 * files, so they travel inside the single executable (`build:sea`). The SDK offers one only when
 * its `requiresBins` are on PATH, and `resolveSkills` leaves one out when a skills folder holds a
 * skill of the same name.
 */
export function bundledSkills(): InlineSkill[] {
  return assistantSkills()
}
