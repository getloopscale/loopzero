import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Writable } from 'node:stream'

import {
  listWorkspaceDirectory,
  parseWorkspaceUri,
  readWorkspaceFile,
  type WorkspaceUri,
  WorkspaceUriError,
} from 'loopzero-host/workspace-uri'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { listClaws } from '../routing/claws.js'

/**
 * `loopclaw path` (OC-158): addresses workspace files as `lzero://<root>/<path>[#<fragment>]`.
 * `main` is the instance workspace (LOOPCLAW_WORKSPACE, else the current directory); any other root
 * is an installed claw's workspace. Parsing and resolution are `loopzero-host/workspace-uri`, which
 * refuses `..`, encoded separators and a symbolic link that leads out of the root.
 *
 * A fragment names a section of a Markdown file (`#Rules`, nested `#Rules/Style`, matched on heading
 * text without case) or a leaf of a JSON file (`#server.ports.0`).
 */

export interface WorkspacePathIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly cwd: string
  readonly stdout: Writable
  readonly stderr: Writable
}

const USAGE =
  'loopclaw path: expected resolve|find|validate <lzero://root/path[#fragment]> [--json] | read <lzero://...> | list <lzero://root[/dir]> [--json] | set <lzero://...#fragment> <value> [--dry-run]'

function rootsOf(io: WorkspacePathIo): (name: string) => string | undefined {
  return (name) => {
    if (name === 'main') {
      const configured = io.env.LOOPCLAW_WORKSPACE?.trim()
      return resolve(io.cwd, configured !== undefined && configured !== '' ? configured : '.')
    }
    return listClaws(io.env).find((entry) => entry.id === name)?.workspace
  }
}

/** A refusal from the resolver, as the usage error the CLI turns into exit code 2 with its message. */
function asUsage(error: unknown): never {
  if (error instanceof WorkspaceUriError) throw new UsageError(`loopclaw path: ${error.message}`, { cause: error })
  throw error
}

interface Section {
  readonly title: string
  readonly path: string
  readonly start: number
  readonly end: number
}

/** Heading sections of a Markdown text (fenced code ignored); `end` is exclusive. */
function sections(lines: readonly string[]): Section[] {
  const found: { level: number; title: string; path: string; start: number; end: number }[] = []
  const stack: { level: number; title: string }[] = []
  let fence = false
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const heading = fence ? null : /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading === null) return
    const level = heading[1]!.length
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop()
    stack.push({ level, title: heading[2]! })
    found.push({
      level,
      title: heading[2]!,
      path: stack.map((entry) => entry.title).join('/'),
      start: index,
      end: lines.length,
    })
  })
  found.forEach((section, i) => {
    const next = found.slice(i + 1).find((other) => other.level <= section.level)
    section.end = next === undefined ? lines.length : next.start
  })
  return found
}

function findSection(lines: readonly string[], fragment: string): Section {
  const wanted = fragment.toLowerCase()
  const all = sections(lines)
  const hit =
    all.find((s) => s.path.toLowerCase() === wanted) ??
    all.find((s) => s.title.toLowerCase() === wanted) ??
    all.find((s) => s.path.toLowerCase().endsWith(`/${wanted}`))
  if (hit === undefined) throw new UsageError(`loopclaw path: no section "${fragment}"`)
  return hit
}

function leaves(value: unknown, prefix: string, out: string[]): string[] {
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value))
      leaves(child, prefix === '' ? key : `${prefix}.${key}`, out)
  } else out.push(prefix)
  return out
}

function walk(root: unknown, fragment: string): { parent: Record<string, unknown>; key: string } {
  const keys = fragment.split('.')
  let node = root
  for (const key of keys.slice(0, -1)) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key))
      throw new UsageError(`loopclaw path: no value at "${fragment}"`)
    node = (node as Record<string, unknown>)[key]
  }
  const key = keys[keys.length - 1]!
  if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key))
    throw new UsageError(`loopclaw path: no value at "${fragment}"`)
  return { parent: node as Record<string, unknown>, key }
}

function isJson(uri: WorkspaceUri): boolean {
  return (uri.segments.at(-1) ?? '').toLowerCase().endsWith('.json')
}

function parseJson(text: string, shown: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new UsageError(`loopclaw path: ${shown} is not valid JSON`, { cause: error })
  }
}

function resolveText(uri: WorkspaceUri, text: string, shown: string): string {
  if (uri.fragment === undefined) return text
  if (isJson(uri)) {
    const { parent, key } = walk(parseJson(text, shown), uri.fragment)
    return `${JSON.stringify(parent[key], null, 2)}\n`
  }
  const lines = text.split('\n')
  const section = findSection(lines, uri.fragment)
  return `${lines.slice(section.start, section.end).join('\n').replace(/\n+$/, '')}\n`
}

/** A JSON value when `value` parses as one, else the text itself: `7` is a number, `kind` a string. */
function jsonValueOf(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function setText(uri: WorkspaceUri, text: string, value: string, shown: string): string {
  if (uri.fragment === undefined) throw new UsageError('loopclaw path set: the address needs a #fragment')
  if (isJson(uri)) {
    const root = parseJson(text, shown)
    const { parent, key } = walk(root, uri.fragment)
    parent[key] = jsonValueOf(value)
    return `${JSON.stringify(root, null, 2)}\n`
  }
  const lines = text.split('\n')
  const section = findSection(lines, uri.fragment)
  const body = value === '' ? [] : ['', ...value.replace(/\n+$/, '').split('\n'), '']
  return [...lines.slice(0, section.start + 1), ...body, ...lines.slice(section.end)].join('\n')
}

function parseArgsOf(args: readonly string[]): { action: string; address: string; rest: string[]; dryRun: boolean; json: boolean } {
  const dryRun = args.includes('--dry-run')
  const json = args.includes('--json')
  const [action = '', address, ...rest] = args.filter((arg) => arg !== '--dry-run' && arg !== '--json')
  if (address === undefined || !['resolve', 'find', 'validate', 'set', 'read', 'list'].includes(action)) throw new UsageError(USAGE)
  if (rest.length !== (action === 'set' ? 1 : 0)) throw new UsageError(USAGE)
  if (dryRun && action !== 'set') throw new UsageError(USAGE)
  if (json && !['resolve', 'list'].includes(action)) throw new UsageError(USAGE)
  return { action, address, rest, dryRun, json }
}

export async function pathCommand(args: readonly string[], io: WorkspacePathIo): Promise<number> {
  loadConfiguration(io.env, io.homeDir)
  const { action, address, rest, dryRun, json } = parseArgsOf(args)
  const roots = rootsOf(io)
  const uri = (() => {
    try {
      return parseWorkspaceUri(address)
    } catch (error) {
      return asUsage(error)
    }
  })()
  if (action === 'list') {
    const { resolved, entries } = await listWorkspaceDirectory(uri, roots).catch(asUsage)
    if (json) io.stdout.write(`${JSON.stringify({ uri: address, path: resolved.path, entries })}\n`)
    else for (const entry of entries) io.stdout.write(`${entry.kind === 'directory' ? `${entry.uri}/` : entry.uri}\n`)
    return 0
  }
  const { resolved, bytes } = await readWorkspaceFile(uri, roots).catch(asUsage)
  if (action === 'read') {
    if (uri.fragment !== undefined) throw new UsageError('loopclaw path read: reads a whole file; drop the #fragment or use resolve')
    io.stdout.write(bytes)
    return 0
  }
  const text = bytes.toString('utf8')
  if (action === 'find') {
    const needle = (uri.fragment ?? '').toLowerCase()
    const all = isJson(uri) ? leaves(parseJson(text, address), '', []) : sections(text.split('\n')).map((section) => section.path)
    const base = address.replace(/#.*$/, '')
    for (const entry of all.filter((candidate) => candidate.toLowerCase().includes(needle)))
      io.stdout.write(`${base}#${entry}\n`)
    return 0
  }
  if (action === 'set') {
    const next = setText(uri, text, rest[0]!, address)
    if (dryRun) io.stdout.write(next)
    else {
      // Written to the resolved path, never the address re-joined: it was checked to be inside the root.
      await writeFile(resolved.path, next)
      io.stdout.write(`Set ${address}\n`)
    }
    return 0
  }
  const out = resolveText(uri, text, address)
  if (action === 'validate') io.stdout.write(`ok ${address}\n`)
  else if (json)
    io.stdout.write(`${JSON.stringify({ uri: address, root: uri.root, path: resolved.path, relativePath: resolved.relativePath, value: out })}\n`)
  else io.stdout.write(out)
  return 0
}

