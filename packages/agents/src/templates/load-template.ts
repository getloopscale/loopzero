/**
 * Read and check an agent template directory (OC-130): the `AGENT.md` manifest and every file it
 * points at. Nothing is written. A template that loads is one {@link materializeAgentTemplate} can
 * copy without meeting a missing file, a link, a path outside the template or a clash between two
 * destinations.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   every path is the caller's template directory or a manifest path checked to resolve inside it */
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'

import { parsePluginManifest } from 'loopzero-sdk'

import { AgentTemplateError } from './template-errors.js'
import {
  AGENT_TEMPLATE_MANIFEST,
  parseAgentManifest,
  type AgentTemplateManifest,
} from './template-manifest.js'

/** Limits a template is held to. */
export const AGENT_TEMPLATE_LIMITS = {
  manifestBytes: 1024 * 1024,
  fileBytes: 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
  files: 4096,
  depth: 16,
} as const

/** A file copied into the workspace: where it comes from (absolute) and where it goes (relative). */
export interface AgentTemplateCopy {
  readonly source: string
  readonly path: string
}

/** A bundled folder (a skill or a plugin): its absolute source and the name it is installed under. */
export interface AgentTemplateFolder {
  readonly source: string
  readonly name: string
}

/** A template that passed every check, ready to materialize. */
export interface AgentTemplate {
  /** The template directory, resolved. */
  readonly root: string
  readonly manifest: AgentTemplateManifest
  /** The `AGENT.md` body; becomes `SOUL.md` when not empty. */
  readonly instructions: string
  readonly files: readonly AgentTemplateCopy[]
  readonly skills: readonly AgentTemplateFolder[]
  readonly plugins: readonly AgentTemplateFolder[]
  /** Bytes of every file the template will copy. */
  readonly totalBytes: number
}

/** Workspace paths the materializer writes itself; a `files` entry may not claim them. */
const RESERVED = ['SOUL.md', '.mcp.json', '.loopzero', 'skills']

class Budget {
  bytes = 0
  files = 0

  add(file: string, size: number): void {
    if (size > AGENT_TEMPLATE_LIMITS.fileBytes) {
      throw new AgentTemplateError(
        'invalid',
        file,
        `is ${String(size)} bytes; a template file may be at most ${String(AGENT_TEMPLATE_LIMITS.fileBytes)}`,
      )
    }
    this.bytes += size
    this.files++
    if (this.files > AGENT_TEMPLATE_LIMITS.files) {
      throw new AgentTemplateError(
        'invalid',
        file,
        `the template holds more than ${String(AGENT_TEMPLATE_LIMITS.files)} files`,
      )
    }
    if (this.bytes > AGENT_TEMPLATE_LIMITS.totalBytes) {
      throw new AgentTemplateError(
        'invalid',
        file,
        `the template's files add up to more than ${String(AGENT_TEMPLATE_LIMITS.totalBytes)} bytes`,
      )
    }
  }
}

/**
 * A manifest path resolved inside `root`: relative, no `..`, and no link anywhere on the way.
 * Returns the absolute path.
 */
function inside(root: string, path: string, field: string): string {
  if (isAbsolute(path) || path.includes('\\')) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `"${path}" must be a relative path with "/" separators`,
      field,
    )
  }
  const normal = normalize(path)
  if (normal === '.' || normal.split(sep).includes('..')) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `"${path}" must stay inside the template`,
      field,
    )
  }
  let current = root
  for (const part of normal.split(sep)) {
    current = join(current, part)
    let stat
    try {
      stat = lstatSync(current)
    } catch {
      throw new AgentTemplateError(
        'invalid',
        AGENT_TEMPLATE_MANIFEST,
        `"${path}" does not exist in the template`,
        field,
      )
    }
    if (stat.isSymbolicLink()) {
      throw new AgentTemplateError(
        'invalid',
        relative(root, current),
        'is a symbolic link; a template holds regular files and folders only',
        field,
      )
    }
  }
  return current
}

function regularFile(root: string, path: string, field: string, budget: Budget): string {
  const absolute = inside(root, path, field)
  const stat = lstatSync(absolute)
  if (!stat.isFile()) throw new AgentTemplateError('invalid', path, 'must be a regular file', field)
  budget.add(path, stat.size)
  return absolute
}

/** Walk a bundled folder: regular files and folders only, within the depth and size limits. */
function walk(root: string, folder: string, budget: Budget, depth = 0): void {
  if (depth > AGENT_TEMPLATE_LIMITS.depth) {
    throw new AgentTemplateError(
      'invalid',
      relative(root, folder),
      `is nested more than ${String(AGENT_TEMPLATE_LIMITS.depth)} levels deep`,
    )
  }
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    const shown = relative(root, path)
    if (entry.isSymbolicLink())
      throw new AgentTemplateError(
        'invalid',
        shown,
        'is a symbolic link; a template holds regular files and folders only',
      )
    if (entry.isDirectory()) {
      if (entry.name === '.git' || entry.name === 'node_modules') {
        throw new AgentTemplateError(
          'invalid',
          shown,
          'must not be bundled; remove it from the template',
        )
      }
      walk(root, path, budget, depth + 1)
    } else if (entry.isFile()) {
      budget.add(shown, lstatSync(path).size)
    } else {
      throw new AgentTemplateError('invalid', shown, 'is neither a regular file nor a folder')
    }
  }
}

function folderOf(
  root: string,
  path: string,
  field: string,
  budget: Budget,
  marker: string,
): string {
  const absolute = inside(root, path, field)
  if (!lstatSync(absolute).isDirectory())
    throw new AgentTemplateError('invalid', path, 'must be a folder', field)
  let markerStat
  try {
    markerStat = lstatSync(join(absolute, marker))
  } catch {
    throw new AgentTemplateError('invalid', path, `has no ${marker}`, field)
  }
  if (!markerStat.isFile())
    throw new AgentTemplateError('invalid', join(path, marker), 'must be a regular file', field)
  walk(root, absolute, budget)
  return absolute
}

function noOverlap(folders: readonly { readonly source: string; readonly field: string }[]): void {
  for (const a of folders) {
    for (const b of folders) {
      if (a !== b && (a.source === b.source || a.source.startsWith(`${b.source}${sep}`))) {
        throw new AgentTemplateError(
          'invalid',
          AGENT_TEMPLATE_MANIFEST,
          'bundles a folder that another entry already bundles',
          a.field,
        )
      }
    }
  }
}

function destinations(
  manifest: AgentTemplateManifest,
  root: string,
  budget: Budget,
): AgentTemplateCopy[] {
  const seen = new Map<string, string>()
  return (manifest.files ?? []).map((entry, index) => {
    const field = `files.${String(index)}.path`
    const normal = normalize(entry.path)
    if (
      isAbsolute(entry.path) ||
      entry.path.includes('\\') ||
      normal === '.' ||
      normal.split(sep).includes('..')
    ) {
      throw new AgentTemplateError(
        'invalid',
        AGENT_TEMPLATE_MANIFEST,
        `"${entry.path}" must be a relative path inside the workspace`,
        field,
      )
    }
    const top = normal.split(sep)[0] ?? ''
    if (RESERVED.includes(top)) {
      throw new AgentTemplateError(
        'invalid',
        AGENT_TEMPLATE_MANIFEST,
        `"${entry.path}" is written by the template itself (${RESERVED.join(', ')})`,
        field,
      )
    }
    const key = normal.toLowerCase()
    const clash = seen.get(key)
    if (clash !== undefined) {
      throw new AgentTemplateError(
        'invalid',
        AGENT_TEMPLATE_MANIFEST,
        `"${entry.path}" is also the destination of ${clash}`,
        field,
      )
    }
    seen.set(key, `files.${String(index)}`)
    return {
      source: regularFile(root, entry.source, `files.${String(index)}.source`, budget),
      path: normal,
    }
  })
}

function uniqueNames(folders: readonly AgentTemplateFolder[], kind: 'skills' | 'plugins'): void {
  const seen = new Set<string>()
  folders.forEach((folder, index) => {
    if (seen.has(folder.name)) {
      throw new AgentTemplateError(
        'invalid',
        AGENT_TEMPLATE_MANIFEST,
        `two ${kind} are named "${folder.name}"`,
        `${kind}.${String(index)}.path`,
      )
    }
    seen.add(folder.name)
  })
}

function pluginName(root: string, folder: string, field: string): string {
  const manifestPath = join(folder, 'PLUGIN.md')
  try {
    return parsePluginManifest(readFileSync(manifestPath, 'utf8')).name
  } catch (error) {
    throw new AgentTemplateError(
      'invalid',
      relative(root, manifestPath),
      error instanceof Error ? error.message : String(error),
      field,
      { cause: error },
    )
  }
}

/** Read the template in `dir` and check every file it names. Throws {@link AgentTemplateError}. */
export function loadAgentTemplate(dir: string): AgentTemplate {
  let root: string
  try {
    root = realpathSync(resolve(dir))
  } catch (error) {
    throw new AgentTemplateError('invalid', dir, 'does not exist', undefined, { cause: error })
  }
  if (!lstatSync(root).isDirectory())
    throw new AgentTemplateError('invalid', dir, 'is not a directory')
  const manifestFile = join(root, AGENT_TEMPLATE_MANIFEST)
  let stat
  try {
    stat = lstatSync(manifestFile)
  } catch {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `is missing; a template directory holds an ${AGENT_TEMPLATE_MANIFEST} at its root`,
    )
  }
  if (!stat.isFile())
    throw new AgentTemplateError('invalid', AGENT_TEMPLATE_MANIFEST, 'must be a regular file')
  if (stat.size > AGENT_TEMPLATE_LIMITS.manifestBytes) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      `is ${String(stat.size)} bytes; the manifest may be at most ${String(AGENT_TEMPLATE_LIMITS.manifestBytes)}`,
    )
  }
  const text = new TextDecoder('utf-8', { fatal: true })
  let source: string
  try {
    source = text.decode(readFileSync(manifestFile))
  } catch (error) {
    throw new AgentTemplateError(
      'invalid',
      AGENT_TEMPLATE_MANIFEST,
      'is not valid UTF-8',
      undefined,
      { cause: error },
    )
  }
  const { manifest, instructions } = parseAgentManifest(source)
  const budget = new Budget()
  const files = destinations(manifest, root, budget)
  const skillEntries = (manifest.skills ?? []).map((entry, index) => {
    const field = `skills.${String(index)}.path`
    const absolute = folderOf(root, entry.path, field, budget, 'SKILL.md')
    return { source: absolute, name: basename(absolute), field }
  })
  const pluginEntries = (manifest.plugins ?? []).map((entry, index) => {
    const field = `plugins.${String(index)}.path`
    const absolute = folderOf(root, entry.path, field, budget, 'PLUGIN.md')
    return { source: absolute, name: pluginName(root, absolute, field), field }
  })
  noOverlap([...skillEntries, ...pluginEntries])
  const skills = skillEntries.map(({ source: folder, name }) => ({ source: folder, name }))
  const plugins = pluginEntries.map(({ source: folder, name }) => ({ source: folder, name }))
  uniqueNames(skills, 'skills')
  uniqueNames(plugins, 'plugins')
  return { root, manifest, instructions, files, skills, plugins, totalBytes: budget.bytes }
}
