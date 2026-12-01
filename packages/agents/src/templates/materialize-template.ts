/**
 * Write a loaded agent template into a new agent workspace (OC-130). The result is an ordinary
 * workspace: nothing keeps it tied to the template afterwards.
 *
 * Layout of the workspace:
 *
 * | Path | From |
 * |---|---|
 * | `SOUL.md` | the `AGENT.md` body (absent when the body is empty) |
 * | each `files[].path` | its `source` |
 * | `skills/<folder>/` | each bundled skill folder |
 * | `.loopzero/plugins/<name>/` | each bundled plugin, installed and trusted by the SDK's `installWorkspacePlugin` |
 * | `.mcp.json` | `mcpServers`, in the `{ "mcpServers": { ... } }` form `loadMcpJson` reads |
 * | `.loopzero/agent-template.json` | the record: the template's name and version, the agent's id, name and model, and the automations |
 *
 * Automations are recorded, never started: a schedule needs a delivery target the template cannot
 * know, so the host decides whether and where each one runs. The record keeps each one with
 * `enabled` as the template declared it.
 *
 * The files are written to a staging sibling and renamed into place, so a failed copy leaves no
 * half-written workspace. Plugins are installed after the rename, because the SDK trusts a plugin by
 * its final path; if one fails, the workspace and the plugins already trusted are removed again.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   paths are the caller's target workspace and the template's own files, checked by loadAgentTemplate */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { installWorkspacePlugin, untrustWorkspacePlugin } from 'loopzero-sdk'

import type { AgentTemplate } from './load-template.js'
import { AgentTemplateError } from './template-errors.js'
import type { AgentTemplateAutomation, AgentTemplateMcpServer } from './template-manifest.js'

/** Where the record of a materialized template lives, relative to the workspace. */
export const AGENT_TEMPLATE_RECORD = join('.loopzero', 'agent-template.json')

const AGENT_ID = /^\w[\w-]{0,63}$/

export interface MaterializeAgentTemplateOptions {
  /** The workspace to create. It must not exist, or be an empty directory. */
  readonly workspace: string
  /** The new agent's id; defaults to the manifest's `agent.id`, then its `name`. */
  readonly agentId?: string
  /**
   * Bundled plugins run code in the agent's process. A template that bundles any is refused
   * unless this is `true`.
   */
  readonly acceptPlugins?: boolean
  /** The time written in the record; defaults to now. */
  readonly now?: () => Date
}

/** What `.loopzero/agent-template.json` holds. */
export interface AgentTemplateRecord {
  readonly schemaVersion: 1
  readonly template: { readonly name: string; readonly version?: string }
  readonly agent: {
    readonly id: string
    readonly name?: string
    readonly description?: string
    readonly model?: string
  }
  readonly createdAt: string
  readonly automations: readonly AgentTemplateAutomation[]
  /**
   * The names of the bundled plugins accepted and installed with the template. A record written
   * before this field existed has none, and reads as `[]`.
   */
  readonly plugins?: readonly string[]
}

/** What was written, for a caller to report. */
export interface MaterializedAgent {
  readonly agentId: string
  /** The workspace, resolved. */
  readonly workspace: string
  readonly record: AgentTemplateRecord
  readonly files: readonly string[]
  readonly skills: readonly string[]
  readonly plugins: readonly string[]
  readonly mcpServers: readonly string[]
}

function agentIdOf(template: AgentTemplate, chosen: string | undefined): string {
  const id = chosen ?? template.manifest.agent?.id ?? template.manifest.name
  if (!AGENT_ID.test(id)) {
    throw new AgentTemplateError(
      'invalid',
      'agentId',
      `"${id}" is not an agent id: letters, digits, "_" or "-", at most 64`,
    )
  }
  return id
}

function emptyTarget(workspace: string): void {
  if (!existsSync(workspace)) return
  if (!lstatSync(workspace).isDirectory() || readdirSync(workspace).length > 0) {
    throw new AgentTemplateError(
      'target_not_empty',
      workspace,
      'already exists and is not an empty directory; choose a new workspace',
    )
  }
}

function mcpFile(servers: Readonly<Record<string, AgentTemplateMcpServer>>): string {
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`
}

function recordOf(template: AgentTemplate, agentId: string, now: Date): AgentTemplateRecord {
  const { manifest } = template
  const agent = manifest.agent
  return {
    schemaVersion: 1,
    template: {
      name: manifest.name,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
    },
    agent: {
      id: agentId,
      ...(agent?.name === undefined ? {} : { name: agent.name }),
      ...((agent?.description ?? manifest.description) === undefined
        ? {}
        : { description: agent?.description ?? manifest.description }),
      ...(agent?.model === undefined ? {} : { model: agent.model }),
    },
    createdAt: now.toISOString(),
    automations: manifest.automations ?? [],
    plugins: template.plugins.map((plugin) => plugin.name),
  }
}

/** Write every part of the template but its plugins into `dir`. */
function writeParts(template: AgentTemplate, dir: string, record: AgentTemplateRecord): void {
  if (template.instructions !== '')
    writeFileSync(join(dir, 'SOUL.md'), `${template.instructions}\n`, { mode: 0o644 })
  for (const file of template.files) {
    const target = join(dir, file.path)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(file.source, target, { errorOnExist: true, force: false })
  }
  for (const skill of template.skills) {
    cpSync(skill.source, join(dir, 'skills', skill.name), {
      recursive: true,
      errorOnExist: true,
      force: false,
    })
  }
  const servers = template.manifest.mcpServers
  if (servers !== undefined && Object.keys(servers).length > 0)
    writeFileSync(join(dir, '.mcp.json'), mcpFile(servers), { mode: 0o600 })
  mkdirSync(join(dir, '.loopzero'), { recursive: true })
  writeFileSync(join(dir, AGENT_TEMPLATE_RECORD), `${JSON.stringify(record, null, 2)}\n`, {
    mode: 0o600,
  })
}

async function installPlugins(template: AgentTemplate, workspace: string): Promise<string[]> {
  const installed: string[] = []
  try {
    for (const plugin of template.plugins) {
      const manifest = await installWorkspacePlugin({ source: plugin.source, workspace })
      installed.push(manifest.name)
    }
    return installed
  } catch (error) {
    // Undo: the trust entries this call added, then the workspace it created.
    for (const name of installed)
      await untrustWorkspacePlugin(join(workspace, '.loopzero', 'plugins', name))
    rmSync(workspace, { recursive: true, force: true })
    throw new AgentTemplateError(
      'invalid',
      'plugins',
      `a bundled plugin could not be installed, so no workspace was created: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      { cause: error },
    )
  }
}

/** Create the agent workspace `template` describes. Throws {@link AgentTemplateError}. */
export async function materializeAgentTemplate(
  template: AgentTemplate,
  options: MaterializeAgentTemplateOptions,
): Promise<MaterializedAgent> {
  const workspace = resolve(options.workspace)
  const agentId = agentIdOf(template, options.agentId)
  if (template.plugins.length > 0 && options.acceptPlugins !== true) {
    throw new AgentTemplateError(
      'consent_required',
      'plugins',
      `the template bundles plugins that run code (${template.plugins.map((plugin) => plugin.name).join(', ')}); accept them explicitly to create the agent`,
    )
  }
  emptyTarget(workspace)
  const record = recordOf(template, agentId, (options.now ?? (() => new Date()))())
  const parent = dirname(workspace)
  mkdirSync(parent, { recursive: true })
  const staging = join(parent, `.${basename(workspace)}.template-${crypto.randomUUID()}`)
  try {
    mkdirSync(staging, { mode: 0o700 })
    writeParts(template, staging, record)
    // An empty target directory is replaced by the staged one; `rmdir` refuses one that filled meanwhile.
    if (existsSync(workspace)) rmdirSync(workspace)
    renameSync(staging, workspace)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    if (error instanceof AgentTemplateError) throw error
    throw new AgentTemplateError(
      'invalid',
      workspace,
      `could not be written: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      { cause: error },
    )
  }
  const plugins = await installPlugins(template, workspace)
  return {
    agentId,
    workspace,
    record,
    files: template.files.map((file) => file.path),
    skills: template.skills.map((skill) => skill.name),
    plugins,
    mcpServers: Object.keys(template.manifest.mcpServers ?? {}),
  }
}

/**
 * The record in `workspace`, or `undefined` when the workspace was not made from a template.
 * A record that exists and cannot be read throws {@link AgentTemplateError}.
 */
export function readAgentTemplateRecord(workspace: string): AgentTemplateRecord | undefined {
  const file = join(workspace, AGENT_TEMPLATE_RECORD)
  if (!existsSync(file)) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new AgentTemplateError('invalid', file, 'is not valid JSON', undefined, { cause: error })
  }
  const record = raw as Partial<AgentTemplateRecord> | null
  if (
    record === null ||
    typeof record !== 'object' ||
    record.schemaVersion !== 1 ||
    typeof record.template?.name !== 'string' ||
    typeof record.agent?.id !== 'string' ||
    typeof record.createdAt !== 'string' ||
    !Array.isArray(record.automations) ||
    (record.plugins !== undefined &&
      (!Array.isArray(record.plugins) || record.plugins.some((name) => typeof name !== 'string')))
  ) {
    throw new AgentTemplateError(
      'invalid',
      file,
      'is not an agent template record (schemaVersion 1 with template, agent, createdAt, automations and an optional list of plugin names)',
    )
  }
  return record as AgentTemplateRecord
}
