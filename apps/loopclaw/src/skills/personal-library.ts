import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { createSkillLibrary, type PersonalSkillLibrary } from 'loopzero-agents/tools'

import { platformAuthenticatesSender, senderKey } from '../authorization/policy.js'
import { LoopClawConfigError } from '../control-plane/errors.js'

/** Answers which personal library, if any, the session of a message gets. */
export type PersonalLibraryOf = (event: MessageEvent) => PersonalSkillLibrary | undefined

/**
 * `LOOPCLAW_SKILL_LIBRARY=on` (OC-140): each person who writes to the assistant in a direct message,
 * on a platform that authenticates its senders, gets a library of their own. Their sessions hold
 * `skill_library` over that library and are offered its skills, which no other person's session
 * sees. The libraries live under `<LOOPCLAW_STATE_DIR>/skill-libraries` (or
 * `<workspace>/.loopclaw/skill-libraries` without a state directory), one folder per person.
 *
 * Granted only where a session serves one person: never in a group, never on a platform whose
 * sender id anyone can claim, and never under `LOOPCLAW_DM_SCOPE=main`, where every direct message
 * shares one session. Unset or `off`: no library.
 */
export function readPersonalLibraries(
  env: Readonly<Record<string, string | undefined>>,
  workspace: string,
  dmScope: string,
): PersonalLibraryOf | undefined {
  const value = env.LOOPCLAW_SKILL_LIBRARY?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return undefined
  if (value !== 'on') {
    throw new LoopClawConfigError('LOOPCLAW_SKILL_LIBRARY must be "on" or "off"', { variable: 'LOOPCLAW_SKILL_LIBRARY' })
  }
  if (dmScope === 'main') {
    throw new LoopClawConfigError(
      'LOOPCLAW_SKILL_LIBRARY=on needs a per-person LOOPCLAW_DM_SCOPE: under "main" every direct message shares one session, so a library could not stay personal',
      { variable: 'LOOPCLAW_SKILL_LIBRARY' },
    )
  }
  const state = env.LOOPCLAW_STATE_DIR?.trim()
  const root = state === undefined || state === '' ? join(workspace, '.loopclaw', 'skill-libraries') : join(state, 'skill-libraries')
  const libraries = createSkillLibrary({ root })
  return (event) =>
    event.channel.type === 'dm' && platformAuthenticatesSender(event.platform)
      ? libraries.forPerson(senderKey(event.platform, event.sender.id))
      : undefined
}
