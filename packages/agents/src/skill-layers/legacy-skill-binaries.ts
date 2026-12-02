import { readFile } from 'node:fs/promises'

import type { InlineSkill } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { loadSkillInstructions, type Skill } from 'loopzero-sdk/skills'

import { skillRequiredBins } from '../foreign-setup/index.js'

/**
 * The top-level keys of a SKILL.md frontmatter block, read line by line as `key: value`.
 *
 * The SDK parses frontmatter itself but keeps only the fields it knows, so the old `requires:` key is
 * gone by the time a `Skill` reaches us; the SDK exposes no raw-field reader. This reader stays
 * tolerant on purpose: a YAML parser rejects an unquoted `: ` inside `description`, which would lose
 * the `requires:` key and offer the skill without its binary gate. An indented line belongs to the
 * key above it (`metadata:` and what it holds), so it is never a top-level key.
 */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

function readTopLevelFields(text: string): Map<string, string> | undefined {
  const match = FRONTMATTER.exec(text)
  if (match === null) return undefined
  const fields = new Map<string, string>()
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon > 0 && !/^\s/.test(line))
      fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }
  return fields
}

/**
 * A discovered skill's file could not be read when its binary gate was checked. The skill is withheld
 * from that resolution rather than offered without the gate.
 */
export class SkillFileReadError extends LoopZeroAgentError {
  override readonly name = 'SkillFileReadError'

  /**
   * @param source - the absolute path of the `SKILL.md` that could not be read.
   * @param options - `cause` is the filesystem error.
   */
  constructor(
    readonly source: string,
    options: { cause: unknown },
  ) {
    super(`skill file ${source} could not be read; the skill is withheld until it can be`, options)
  }
}

/** Something a host should log about a skill file; the adapter never writes anywhere itself. */
export interface LegacySkillWarning {
  /**
   * `deprecated-requires-key`: the file still says `requires:` (sent once per file per adapter).
   * `unreadable-skill-file`: the file could not be read and the skill was withheld (sent each time).
   */
  readonly reason: 'deprecated-requires-key' | 'unreadable-skill-file'
  /** The absolute path of the `SKILL.md`. */
  readonly source: string
  /** A sentence naming the file and what to do, ready to log. */
  readonly message: string
  /** Set for `unreadable-skill-file`. */
  readonly error?: SkillFileReadError
}

/** What one adapter run found among the discovered skills. */
export interface LegacySkillAdaptation {
  /** Inline copies that carry the binaries the file names outside `requires-bins`. */
  readonly inline: InlineSkill[]
  /** Names of discovered skills whose file could not be read; they must not be offered. */
  readonly withheld: ReadonlySet<string>
}

/** Runs over the skills the SDK discovered; see {@link createLegacySkillBinaries}. */
export type LegacySkillBinaries = (winners: readonly Skill[]) => Promise<LegacySkillAdaptation>

/** What {@link createLegacySkillBinaries} takes. */
export interface LegacySkillBinariesOptions {
  /** Receives every warning; required, so nothing the adapter finds is dropped. */
  readonly onWarning: (warning: LegacySkillWarning) => void
}

function unreadable(skill: Skill, cause: unknown): LegacySkillWarning {
  const error = new SkillFileReadError(skill.source, { cause })
  return { reason: 'unreadable-skill-file', source: skill.source, message: error.message, error }
}

/**
 * One release of compatibility for two ways a SKILL.md names its binaries that the SDK does not read:
 * the old top-level `requires: a, b` key, and another harness's `metadata` block (OC-71). The SDK
 * reads only `requires-bins`, so either file would be offered without its binary gate.
 *
 * For each such skill the adapter returns an inline copy that keeps everything the SDK parsed
 * (`disable-model-invocation` and the rest), takes its body from the SDK's `loadSkillInstructions`,
 * and adds `requiresBins`, so the SDK's own PATH gate applies. The file is read, never changed.
 * A skill that already declares `requires-bins` gets no copy. A `requires:` key is warned once per
 * file for the life of the adapter, whether or not it supplied binaries.
 *
 * A skill whose file cannot be read is withheld (fails closed for that skill only) and reported with
 * a {@link SkillFileReadError}; the other skills are unaffected.
 */
export function createLegacySkillBinaries(
  options: LegacySkillBinariesOptions,
): LegacySkillBinaries {
  const warned = new Set<string>()
  const warnDeprecated = (skill: Skill): void => {
    if (warned.has(skill.source)) return
    warned.add(skill.source)
    options.onWarning({
      reason: 'deprecated-requires-key',
      source: skill.source,
      message: `${skill.source}: the "requires:" key is deprecated and will stop working in the next release; rename it to "requires-bins:"`,
    })
  }

  /** The bins the file names outside `requires-bins`, or `undefined` when the SDK gate already covers it. */
  const legacyBins = (
    skill: Skill,
    text: string,
    fields: Map<string, string>,
  ): string[] | undefined => {
    const legacy = fields.get('requires')
    if (legacy === undefined) {
      const foreign = skillRequiredBins(text)
      return skill.requiresBins === undefined && foreign.length > 0 ? foreign : undefined
    }
    warnDeprecated(skill)
    const bins = legacy
      .split(',')
      .map((bin) => bin.trim())
      .filter((bin) => bin !== '')
    return skill.requiresBins !== undefined || bins.length === 0 ? undefined : bins
  }

  return async (winners) => {
    const inline: InlineSkill[] = []
    const withheld = new Set<string>()
    for (const skill of winners) {
      let text: string
      try {
        text = await readFile(skill.source, 'utf8')
      } catch (cause) {
        withheld.add(skill.name)
        options.onWarning(unreadable(skill, cause))
        continue
      }
      // Rewritten without frontmatter since discovery: the SDK will not discover it either.
      const fields = readTopLevelFields(text)
      if (fields === undefined) continue
      const requiresBins = legacyBins(skill, text, fields)
      if (requiresBins === undefined) continue
      let instructions: string
      try {
        instructions = await loadSkillInstructions(skill)
      } catch (cause) {
        withheld.add(skill.name)
        options.onWarning(unreadable(skill, cause))
        continue
      }
      inline.push({ ...skill, instructions, requiresBins })
    }
    return { inline, withheld }
  }
}
