/**
 * `loopzero-agents/skills` — skill roots with precedence, refreshed per turn, over the SDK's own
 * discovery (`loopzero-sdk/skills`).
 *
 * A subpath rather than a member of the root barrel: it reads the filesystem and, for skills written
 * for another harness, parses YAML, which an agent without folder skills should not load (ADR 0033).
 */
export { discoverSkillsInOrder } from './skill-layers/discover-in-order.js'
export { isSkillDisclosed, type SkillDisclosureFlags } from './skill-layers/skill-disclosure.js'
export {
  createLegacySkillBinaries,
  SkillFileReadError,
  type LegacySkillAdaptation,
  type LegacySkillBinaries,
  type LegacySkillBinariesOptions,
  type LegacySkillWarning,
} from './skill-layers/legacy-skill-binaries.js'
export {
  createSkillLayers,
  type SkillLayers,
  type SkillLayerSettings,
  type SkillLayersOptions,
} from './skill-layers/skill-layers.js'
/** The SDK's discovered-skill record these signatures return, so a consumer names it from here. */
export type { Skill } from 'loopzero-sdk/skills'
