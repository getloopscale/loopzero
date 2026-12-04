import { basename, dirname } from 'node:path'

import { SkillReadTool, type CustomTool, type InlineSkill } from 'loopzero-sdk'
import { resolveSkillRoots, type Skill } from 'loopzero-sdk/skills'

import { discoverSkillsInOrder } from './discover-in-order.js'
import type { LegacySkillBinaries } from './legacy-skill-binaries.js'
import { isSkillDisclosed } from './skill-disclosure.js'

/**
 * The SDK `SkillsSettings` fields a skill-layers agent is given. `bundledDirs` holds every root in
 * precedence order; the SDK takes the first skill of a name from them.
 */
export interface SkillLayerSettings {
  readonly bundledDirs: string[]
  /**
   * The first root again. With the `project` setting source on, the SDK reads `skillsDir` in place of
   * its own project and plugin roots, so it does not search those ahead of `bundledDirs`, which already
   * lists them in order. Without the `project` source the SDK ignores it.
   */
  readonly skillsDir?: string
  readonly inline: InlineSkill[]
  /**
   * Present only when a skill had to be withheld (its file could not be read, or the operator switched
   * it off through `disabled`): every other skill's name, so the SDK lists the withheld one nowhere.
   * Absent means every skill is enabled.
   */
  readonly enabled?: string[]
}

/** What {@link createSkillLayers} reads. */
export interface SkillLayersOptions {
  /** Skill directories in precedence order (for example workspace, then user, then libraries). */
  readonly roots: readonly string[]
  /**
   * Also read the project roots and plugin skill folders the SDK's `resolveSkillRoots` reports, after
   * `roots`. Pass it only when the trust gate granted the `project` setting source. `cwd` defaults to
   * `process.cwd()` as it is at each resolution, not when the layers are created.
   */
  readonly project?: { readonly cwd?: string }
  /**
   * Inline skill lists; a later list wins a name. A folder skill of the same name wins over all of
   * them when the layers are resolved.
   */
  readonly inline?: readonly (readonly InlineSkill[])[]
  /** The legacy-key adapter from `createLegacySkillBinaries`; one per process keeps its warnings once per file. */
  readonly legacy: LegacySkillBinaries
  /**
   * The names an operator switched off, read again at every resolution, so a switch flipped while the
   * process runs reaches the next turn. A switched-off name is withheld wherever it comes from (a
   * folder, an inline list, a legacy adaptation): the SDK does not list it and `skill_read` does not
   * serve it. A name no layer holds is ignored.
   */
  readonly disabled?: () => Iterable<string>
  /**
   * The plugins an operator switched off, read again at every resolution: with `project` on, the skill
   * folder of a plugin bundle (`<plugins root>/<plugin folder>/skills`) whose folder has one of these
   * names is not read. A plugin installed by `installWorkspacePlugin` sits in a folder of its manifest name.
   */
  readonly disabledPlugins?: () => Iterable<string>
}

/** Skill roots with precedence, rebuilt from disk on every call. */
export interface SkillLayers {
  /** The settings with no disk read: the roots, and the inline lists merged without folder shadowing. */
  readonly settings: SkillLayerSettings
  /**
   * The settings for one turn, read from disk now: a folder skill beats an inline one of its name, a
   * legacy `requires:` or foreign `metadata` skill goes inline with its binaries, and an unreadable
   * skill is withheld. Hand this to the SDK as a function-valued `skills` so a skill installed after a
   * session opened is offered on that session's next turn.
   */
  resolve(): Promise<SkillLayerSettings>
  /**
   * What `skill_read` serves, from one fresh disk scan: the discovered winners with the inline skills
   * over them, minus anything withheld, hidden by `disable-model-invocation` or missing a binary.
   */
  readable(): Promise<(Skill | InlineSkill)[]>
  /** A `skill_read` tool over {@link SkillLayers.readable}, re-evaluated on every call. */
  skillRead(): CustomTool
}

/** Later lists win a name. */
function mergeInlineLists(lists: readonly (readonly InlineSkill[])[]): InlineSkill[] {
  const byName = new Map<string, InlineSkill>()
  for (const skill of lists.flat()) byName.set(skill.name, skill)
  return [...byName.values()]
}

function dirSettings(dirs: string[]): Pick<SkillLayerSettings, 'bundledDirs' | 'skillsDir'> {
  return { bundledDirs: dirs, ...(dirs.length === 0 ? {} : { skillsDir: dirs[0] }) }
}

/**
 * Skill roots with precedence (the first root to hold a name wins), optional project and plugin roots,
 * inline skills a folder skill can shadow, the legacy `requires:` gate, and a filtered `skill_read`,
 * all resolved from disk on each call through the SDK's own discovery.
 *
 * Why a second reader exists next to the bridge's `skillsRead: 'advertised'`: that reader serves the
 * snapshot of the SDK agent's own skills manager, which is right for an agent created with static
 * skills. An agent created with a function-valued `skills` (this per-turn refresh) gets a new manager
 * from the SDK on every send, and the SDK does not expose it, so there is no snapshot to read. This
 * reader resolves the same layers the turn was given instead. One consequence: a `SKILL.md` edited
 * during a turn is read here as it is now, while the bridge reader keeps the flags of its snapshot.
 *
 * `settings` lets an inline skill beat a folder skill (the SDK's own merge); `resolve()` does the
 * opposite. Only `resolve()` should reach the SDK; `settings` is the shape before any disk read.
 */
export function createSkillLayers(options: SkillLayersOptions): SkillLayers {
  const merged = mergeInlineLists(options.inline ?? [])
  const explicit = [...options.roots]

  const rootsNow = async (): Promise<string[]> => {
    if (options.project === undefined) return explicit
    // Called with no `skills` settings, the SDK reports only `project` and `plugin` roots: the
    // `skillsDir`, `user` and `bundled` kinds come from settings, and ours are `roots` above.
    const found = await resolveSkillRoots({
      cwd: options.project.cwd ?? process.cwd(),
      settingSources: ['project', 'plugins'],
    })
    const offPlugins = new Set(options.disabledPlugins?.() ?? [])
    const kept = found.filter(
      (root) => root.kind !== 'plugin' || !offPlugins.has(basename(dirname(root.dir))),
    )
    return [...explicit, ...kept.map((root) => root.dir)]
  }

  const resolveTurn = async (): Promise<{ settings: SkillLayerSettings; winners: Skill[] }> => {
    const dirs = await rootsNow()
    const off = new Set(options.disabled?.() ?? [])
    const discovered = await discoverSkillsInOrder(dirs)
    const folderNames = new Set(discovered.map((skill) => skill.name))
    const ours = merged.filter((skill) => !folderNames.has(skill.name))
    const legacy = await options.legacy(discovered)
    const winners = discovered.filter(
      (skill) => !legacy.withheld.has(skill.name) && !off.has(skill.name),
    )
    const inline = [...ours, ...legacy.inline].filter((skill) => !off.has(skill.name))
    const enabled =
      legacy.withheld.size === 0 && off.size === 0
        ? {}
        : {
            enabled: [
              ...new Set([
                ...winners.map((skill) => skill.name),
                ...inline.map((skill) => skill.name),
              ]),
            ],
          }
    return { settings: { ...dirSettings(dirs), inline, ...enabled }, winners }
  }

  const readable = async (): Promise<(Skill | InlineSkill)[]> => {
    const { settings, winners } = await resolveTurn()
    const byName = new Map<string, Skill | InlineSkill>()
    for (const skill of winners) byName.set(skill.name, skill)
    for (const skill of settings.inline) byName.set(skill.name, skill)
    return [...byName.values()].filter((skill) => isSkillDisclosed(skill))
  }

  return {
    settings: { ...dirSettings(explicit), inline: merged },
    resolve: async () => (await resolveTurn()).settings,
    readable,
    skillRead: () => SkillReadTool.create(readable),
  }
}
