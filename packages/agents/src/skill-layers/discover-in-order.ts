import { discoverSkills, type Skill } from 'loopzero-sdk/skills'

/**
 * The valid skills under `dirs`, as the SDK's `discoverSkills` reads them, with root precedence
 * applied: the first directory to hold a name wins and a later skill of that name is dropped. A
 * skill the SDK rejects (malformed frontmatter, a symlink escaping its root) never takes a name.
 *
 * @param dirs - skill roots in precedence order; a missing directory contributes nothing.
 * @returns one skill per name, in root order and then in the order each root lists them.
 */
export async function discoverSkillsInOrder(dirs: readonly string[]): Promise<Skill[]> {
  const winners = new Map<string, Skill>()
  for (const dir of dirs)
    for (const skill of await discoverSkills(dir))
      if (!winners.has(skill.name)) winners.set(skill.name, skill)
  return [...winners.values()]
}
