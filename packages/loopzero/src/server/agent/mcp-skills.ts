/**
 * The Skills extension of MCP (`io.modelcontextprotocol/skills`) on the server: a client lists the
 * skills an agent publishes and reads them as `skill://` resources, with a digest for every file.
 * The official `SkillCatalog` builds and serves them; this names where they come from.
 */
import { resolve } from 'node:path'

import {
  memorySkillFiles,
  SkillCatalog,
  type SkillFiles,
} from '@modelcontextprotocol/server/ext/skills'
import { nodeSkillFiles } from '@modelcontextprotocol/server/ext/skills/node'
import type { InlineSkill } from 'loopzero-sdk'

/** The skills an agent publishes to MCP clients. Every file of a skill is readable by them. */
export interface McpSkillsDeclaration {
  /** Folders of skill folders, each with a `SKILL.md`. A relative one starts at the working directory. */
  readonly dirs?: readonly string[]
  /** Skills written in code. One of these wins over a folder of the same name. */
  readonly inline?: readonly InlineSkill[]
}

function problemWith(declared: unknown): string | undefined {
  if (declared === null || typeof declared !== 'object') return 'mcpSkills must be an object'
  const { dirs, inline } = declared as { dirs?: unknown; inline?: unknown }
  if (dirs !== undefined && !(Array.isArray(dirs) && dirs.every((d) => typeof d === 'string'))) {
    return 'mcpSkills.dirs must be a list of folders'
  }
  if (inline !== undefined && !Array.isArray(inline)) return 'mcpSkills.inline must be a list'
  return undefined
}

/** What the agent module declares as `export const mcpSkills`. */
export function readMcpSkills(mod: unknown): McpSkillsDeclaration | undefined {
  const declared = (mod as { mcpSkills?: unknown } | null | undefined)?.mcpSkills
  if (declared === undefined) return undefined
  const problem = problemWith(declared)
  if (problem !== undefined) throw new Error(problem)
  return declared as McpSkillsDeclaration
}

/** The files of an inline skill, as they would be on disk. JSON strings are YAML. */
function filesOf(skill: InlineSkill): [string, string][] {
  const frontmatter = `name: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}`
  return [
    [`${skill.name}/SKILL.md`, `---\n${frontmatter}\n---\n\n${skill.instructions}\n`],
    ...Object.entries(skill.references ?? {}).map(([file, content]): [string, string] => [
      `${skill.name}/references/${file}`,
      content,
    ]),
  ]
}

/** Several roots as one. The first root to hold a skill's folder has all of it. */
function firstOf(roots: readonly SkillFiles[]): SkillFiles {
  const owners = new Map<string, SkillFiles>()
  const ownerOf = (path: string): SkillFiles => {
    const owner = owners.get(path.split('/')[0])
    if (owner === undefined) throw new Error(`no published skill has the file ${path}`)
    return owner
  }
  return {
    list: async (dir) => {
      if (dir !== '') return ownerOf(dir).list(dir)
      owners.clear()
      const found = []
      for (const root of roots) {
        for (const entry of await root.list('')) {
          if (entry.kind === 'file' || owners.has(entry.name)) continue
          owners.set(entry.name, root)
          found.push(entry)
        }
      }
      return found
    },
    read: (path) => ownerOf(path).read(path),
  }
}

const catalogs = new WeakMap<McpSkillsDeclaration, Promise<SkillCatalog>>()

/** The catalog of a declaration, built once: a skill edited later is served after a restart. */
export function mcpSkillCatalog(declared: McpSkillsDeclaration): Promise<SkillCatalog> {
  const known = catalogs.get(declared)
  if (known !== undefined) return known
  const inline = memorySkillFiles(Object.fromEntries((declared.inline ?? []).flatMap(filesOf)))
  const folders = (declared.dirs ?? []).map((dir) => nodeSkillFiles(resolve(dir)))
  const catalog = SkillCatalog.load(firstOf([inline, ...folders]), {
    onWarning: ({ path, message }) => {
      console.error(`[loopzero] mcpSkills: ${path}: ${message}`)
    },
  })
  catalogs.set(declared, catalog)
  // A folder that could not be read is tried again on the next request.
  catalog.catch(() => catalogs.delete(declared))
  return catalog
}
