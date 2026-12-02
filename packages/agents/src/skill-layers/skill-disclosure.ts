import { binaryOnPath } from 'loopzero-sdk/skills'

/** The two flags that decide whether the model is told a skill exists. */
export interface SkillDisclosureFlags {
  /** `disable-model-invocation: true`: the model is never told this skill exists. */
  readonly disableModelInvocation?: boolean
  /** `requires-bins`: every executable named must be on PATH for the skill to be offered. */
  readonly requiresBins?: readonly string[]
}

/**
 * Whether the model is offered `skill`: it is not hidden with `disable-model-invocation`, and every
 * binary it requires resolves on PATH. This is the SDK's own rule for the `<skills>` block; the SDK
 * exposes no predicate for it, so it is restated here once, over the SDK's `binaryOnPath`, and every
 * `skill_read` this package builds serves only what passes it.
 *
 * @param skill - a discovered or inline skill.
 * @param onPath - the PATH lookup; the SDK's `binaryOnPath` unless a test injects one.
 */
export function isSkillDisclosed(
  skill: SkillDisclosureFlags,
  onPath: (bin: string) => boolean = binaryOnPath,
): boolean {
  return (
    skill.disableModelInvocation !== true && (skill.requiresBins ?? []).every((bin) => onPath(bin))
  )
}
