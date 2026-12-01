/* eslint-disable security/detect-non-literal-fs-filename --
   the only paths probed are this module's own ancestors joined with a fixed skill name */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** The skill folders `creativeSkillsDir()` holds, each a `<name>/SKILL.md` with its scripts. */
export const CREATIVE_SKILL_NAMES = [
  'create-blobster',
  'create-template',
  'creative-project',
] as const

/** The package was installed without its `skills` folder. */
export class CreativeSkillsMissingError extends LoopZeroAgentError {
  override readonly name = 'CreativeSkillsMissingError'

  constructor(from: string) {
    super(`the loopzero-agents skills folder was not found above ${from}; reinstall the package`, {
      code: 'CREATIVE_SKILLS_MISSING',
      isRetryable: false,
    })
  }
}

/**
 * The directory holding the creative skills that ship with this package: `create-blobster`
 * (a Blobster avatar from a design file, rendered by `renderBlobsterSvg`), `create-template` (an
 * agent package drafted for review) and `creative-project` (branding, posters and illustrations
 * worked on as named candidates). Each is a `<name>/SKILL.md` folder whose instructions point at
 * their scripts through `${CLAUDE_SKILL_DIR}`, so the agent needs a shell to run them.
 *
 * Pass it in `skills.bundledDirs` to `Agent.create`; a workspace skill of the same name still wins.
 *
 * @example
 * ```ts
 * const agent = await Agent.create({ model, skills: { bundledDirs: [creativeSkillsDir()] } })
 * ```
 */
export function creativeSkillsDir(): string {
  const from = dirname(fileURLToPath(import.meta.url))
  // `dist/tools.js` sits one level under the package root and this source file two; both are probed.
  let current = from
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = join(current, 'skills')
    if (existsSync(join(candidate, CREATIVE_SKILL_NAMES[0], 'SKILL.md'))) return candidate
    current = dirname(current)
  }
  throw new CreativeSkillsMissingError(from)
}
