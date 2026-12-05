import type { SkillSearchSettings, ToolSearchSettings } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** The SDK's on-demand catalogs, as `LOOPCLAW_TOOL_SEARCH` and `LOOPCLAW_SKILL_SEARCH` set them. */
export interface CatalogSearch {
  readonly toolSearch?: ToolSearchSettings
  readonly skillSearch?: SkillSearchSettings
}

function modeOf(env: Env, variable: 'LOOPCLAW_TOOL_SEARCH' | 'LOOPCLAW_SKILL_SEARCH'): 'auto' | 'always' | undefined {
  const value = env[variable]?.trim() ?? ''
  if (value === '' || value === 'off') return undefined
  if (value === 'auto' || value === 'always') return value
  throw new LoopClawConfigError(`${variable} must be auto, always or off, not "${value}"`, { variable })
}

/**
 * `LOOPCLAW_TOOL_SEARCH` keeps the custom and MCP tools out of the request behind `tool_search`, and
 * `LOOPCLAW_SKILL_SEARCH` keeps the skills out of the prompt behind `skill_search` and `skill_read`,
 * as OpenClaw's tool search and installed-skill tools do (OC-145, OC-139). `auto` searches only past
 * the SDK's threshold (30 tools, 20 skills), `always` whenever there is one; unset or `off` lists
 * everything, as before. Any other value refuses the start, naming the variable.
 */
export function readCatalogSearch(env: Env): CatalogSearch {
  const tools = modeOf(env, 'LOOPCLAW_TOOL_SEARCH')
  const skills = modeOf(env, 'LOOPCLAW_SKILL_SEARCH')
  return {
    ...(tools === undefined ? {} : { toolSearch: { mode: tools } }),
    ...(skills === undefined ? {} : { skillSearch: { mode: skills } }),
  }
}
