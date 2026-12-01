import { existsSync, readdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { Writable } from 'node:stream'

import {
  AgentTemplateError,
  loadAgentTemplate,
  materializeAgentTemplate,
  readAgentTemplateRecord,
  type AgentTemplate,
} from 'loopzero-agents/templates'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { listClaws } from '../routing/claws.js'
import { MAIN_AGENT } from '../routing/routing-env.js'

/**
 * `loopclaw templates validate <dir> | create <dir> --agent <id> [--workspace <dir>] [--accept-plugins] | list`
 * (OC-130): an agent template is a directory with an `AGENT.md` manifest (`loopzero-agents/templates`).
 * `create` checks it and writes a new, ordinary agent workspace, by default
 * `<LOOPCLAW_STATE_DIR>/agents/<id>/workspace`, then prints the `LOOPCLAW_AGENTS` entry that adds the
 * agent. `list` shows the agents made from a template under the state directory.
 *
 * What a `LOOPCLAW_AGENTS` agent reads from that workspace: the persona files (`SOUL.md` and the
 * other persona names) and `skills/`, in its chat replies and its automations alike. The template's
 * automations (`.loopzero/agent-template.json`) run on the scheduler as that agent, answering into
 * the local inbox, with the template's MCP servers (`.mcp.json`) and the plugins accepted with
 * `--accept-plugins` (`.loopzero/plugins/`). A routed chat reply loads neither servers nor plugins:
 * a chat agent holds no server and loads no installed plugin. `create` says so when the template has them.
 */

export interface TemplatesIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly cwd: string
  readonly stdout: Writable
  readonly stderr: Writable
}

const ID = /^\w+$/
const USAGE = 'loopclaw templates: expected validate <dir> | create <dir> --agent <id> [--workspace <dir>] [--accept-plugins] | list'

function agentsDir(env: Readonly<Record<string, string | undefined>>): string {
  const state = env.LOOPCLAW_STATE_DIR?.trim()
  if (state === undefined || state === '' || !isAbsolute(state)) {
    throw new UsageError('loopclaw templates: LOOPCLAW_STATE_DIR is not set; run loopclaw onboard first, or pass --workspace')
  }
  return join(state, 'agents')
}

function load(dir: string, io: TemplatesIo): AgentTemplate {
  try {
    return loadAgentTemplate(resolve(io.cwd, dir))
  } catch (error) {
    if (error instanceof AgentTemplateError) throw new UsageError(`loopclaw templates: ${error.message}`)
    throw error
  }
}

function describe(template: AgentTemplate): string[] {
  const { manifest } = template
  return [
    `Template: ${manifest.name}${manifest.version === undefined ? '' : ` ${manifest.version}`}`,
    `  instructions: ${template.instructions === '' ? 'none' : 'SOUL.md'}`,
    `  files: ${String(template.files.length)}, skills: ${String(template.skills.length)}, plugins: ${String(template.plugins.length)}`,
    `  MCP servers: ${String(Object.keys(manifest.mcpServers ?? {}).length)}, automations: ${String((manifest.automations ?? []).length)}`,
  ]
}

function checkAgentId(id: string, env: Readonly<Record<string, string | undefined>>): void {
  if (!ID.test(id) || id === MAIN_AGENT) {
    throw new UsageError('loopclaw templates: --agent must be word characters (letters, digits, "_") and not "main"')
  }
  if (listClaws(env).some((claw) => claw.id === id)) {
    throw new UsageError(`loopclaw templates: agent ${id} is already an installed claw; choose another id`)
  }
  const named = (env.LOOPCLAW_AGENTS ?? '').split(',').map((entry) => entry.split('=')[0]?.trim())
  if (named.includes(id)) throw new UsageError(`loopclaw templates: LOOPCLAW_AGENTS already names agent ${id}; choose another id`)
}

async function create(args: readonly string[], env: NodeJS.ProcessEnv, io: TemplatesIo): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      strict: true,
      options: { agent: { type: 'string' }, workspace: { type: 'string' }, 'accept-plugins': { type: 'boolean' } },
    })
  } catch (error) {
    throw new UsageError(`loopclaw templates create: ${(error as Error).message}`)
  }
  const [dir, ...extra] = parsed.positionals
  const id = parsed.values.agent?.trim()
  if (dir === undefined || extra.length > 0 || id === undefined || id === '') throw new UsageError(USAGE)
  checkAgentId(id, env)
  const workspace = parsed.values.workspace === undefined ? join(agentsDir(env), id, 'workspace') : resolve(io.cwd, parsed.values.workspace)
  const template = load(dir, io)
  let made
  try {
    made = await materializeAgentTemplate(template, { workspace, agentId: id, acceptPlugins: parsed.values['accept-plugins'] === true })
  } catch (error) {
    if (error instanceof AgentTemplateError) {
      const hint = error.reason === 'consent_required' ? '; pass --accept-plugins to install them' : ''
      throw new UsageError(`loopclaw templates: ${error.message}${hint}`)
    }
    throw error
  }
  const lines = [
    ...describe(template),
    `Created agent ${made.agentId} in ${made.workspace}`,
    `Add it to LOOPCLAW_AGENTS (comma-separated with the others) and route a platform to it with LOOPCLAW_ROUTES:`,
    `  LOOPCLAW_AGENTS=${made.agentId}=${made.workspace}`,
  ]
  const automationOnly = [
    made.mcpServers.length > 0 ? `MCP servers (${made.mcpServers.join(', ')})` : undefined,
    made.plugins.length > 0 ? `plugins (${made.plugins.join(', ')})` : undefined,
  ].filter((part): part is string => part !== undefined)
  const automations = made.record.automations.map((automation) => automation.id)
  if (automations.length > 0) {
    lines.push(`Automations (${automations.join(', ')}) run on the scheduler as this agent once LOOPCLAW_AGENTS names it; their answers go to the local inbox.`)
  }
  if (automationOnly.length > 0) {
    lines.push(`Its ${automationOnly.join(' and ')} reach its automations only; a routed chat reply loads neither.`)
  }
  if (made.record.agent.model !== undefined) lines.push(`The template suggests the model ${made.record.agent.model}; the agent runs on LOOPCLAW_MODEL.`)
  io.stdout.write(`${lines.join('\n')}\n`)
  return 0
}

function list(env: NodeJS.ProcessEnv, io: TemplatesIo): number {
  const dir = agentsDir(env)
  if (!existsSync(dir)) return 0
  const routed = new Set((env.LOOPCLAW_AGENTS ?? '').split(',').map((entry) => entry.split('=')[0]?.trim()))
  for (const name of readdirSync(dir).sort()) {
    const workspace = join(dir, name, 'workspace')
    let record
    try {
      record = readAgentTemplateRecord(workspace)
    } catch (error) {
      // One malformed record is named and the others are still listed; any other failure stops the listing.
      if (!(error instanceof AgentTemplateError)) throw error
      io.stderr.write(`loopclaw templates: ${error.message}\n`)
      continue
    }
    if (record === undefined) continue
    const version = record.template.version === undefined ? '' : `@${record.template.version}`
    const state = routed.has(record.agent.id) ? 'in LOOPCLAW_AGENTS' : 'not in LOOPCLAW_AGENTS'
    io.stdout.write(`${record.agent.id}\t${record.template.name}${version}\t${state}\t${workspace}\n`)
  }
  return 0
}

export async function templatesCommand(args: readonly string[], io: TemplatesIo): Promise<number> {
  const [action, ...rest] = args
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  if (action === 'list' && rest.length === 0) return list(env, io)
  if (action === 'validate' && rest.length === 1) {
    io.stdout.write(`${[...describe(load(rest[0]!, io)), 'Valid.'].join('\n')}\n`)
    return 0
  }
  if (action === 'create') return create(rest, env, io)
  throw new UsageError(USAGE)
}
