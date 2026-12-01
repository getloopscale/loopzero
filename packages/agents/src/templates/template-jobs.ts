/**
 * What an agent made from a template needs at run time (OC-130): its scheduled automations as
 * scheduler jobs that run as that agent, the MCP servers its `.mcp.json` declares, and the plugins
 * accepted with it.
 *
 * An automation whose requirements are not met is returned disabled, with the reason, rather than
 * left out or started anyway: a referenced variable the host does not set, an MCP entry the loader
 * refuses, or an accepted plugin no longer in the workspace. Fixing the requirement and restarting
 * enables it; nothing enables it in the meantime. An automation the template itself declared with
 * `enabled: false` stays disabled.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { listWorkspacePlugins } from 'loopzero-sdk'

import { loadMcpServersFile, McpFileError, type McpServersPolicy } from '../bridge/mcp-file.js'
import type { ScheduledJob, ScheduleTarget } from '../schedule/job-store.js'
import type { McpServersMap } from '../types.js'

import { readAgentTemplateRecord, type AgentTemplateRecord } from './materialize-template.js'
import { AgentTemplateError } from './template-errors.js'
import type { AgentTemplateAutomation } from './template-manifest.js'

export interface AgentTemplateJobsOptions {
  /** The id the host runs the agent under; each job's `agent`. */
  readonly agentId: string
  /** Where each automation's answer goes: a template names no delivery target. */
  readonly target: ScheduleTarget
  /** The environment `${VAR}` references in `.mcp.json` resolve against. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** The policy the MCP servers are held to; the loader's strict defaults when absent. */
  readonly policy?: McpServersPolicy
}

/** One automation of the template, as a job, and why it is disabled when it is. */
export interface AgentTemplateJob {
  readonly automation: AgentTemplateAutomation
  readonly job: ScheduledJob
  /** Absent: the job may be scheduled. Present: why it must not be. */
  readonly disabled?: string
}

/** What an agent workspace made from a template brings to the host. */
export interface AgentTemplateRuntime {
  readonly agentId: string
  readonly workspace: string
  readonly record: AgentTemplateRecord
  /** The servers of `.mcp.json`, references resolved; `{}` without the file. */
  readonly mcpServers: McpServersMap
  /** The accepted plugins found in the workspace. The SDK still loads only the trusted ones. */
  readonly plugins: readonly string[]
  /** Each requirement that is not met, in words; empty when every one is. */
  readonly missing: readonly string[]
  readonly jobs: readonly AgentTemplateJob[]
}

function serversOf(
  workspace: string,
  options: AgentTemplateJobsOptions,
): { servers: McpServersMap; missing: string[] } {
  const file = join(workspace, '.mcp.json')
  if (!existsSync(file)) return { servers: {}, missing: [] }
  const missing: string[] = []
  try {
    const servers = loadMcpServersFile(file, {
      env: { ...options.env },
      onWarn: (warning) => missing.push(warning),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
    })
    return { servers, missing }
  } catch (error) {
    if (!(error instanceof McpFileError)) throw error
    throw new AgentTemplateError('invalid', file, error.message, undefined, { cause: error })
  }
}

/** The job id of an automation: the agent's id and the automation's, so two agents never clash. */
export function agentTemplateJobId(agentId: string, automationId: string): string {
  return `agent-${agentId}-${automationId}`
}

/**
 * Read the record, `.mcp.json` and plugins of `workspace` and turn the automations into jobs.
 * `undefined` when the workspace was not made from a template. A record or `.mcp.json` that cannot
 * be read throws {@link AgentTemplateError}.
 */
export async function agentTemplateJobs(
  workspace: string,
  options: AgentTemplateJobsOptions,
): Promise<AgentTemplateRuntime | undefined> {
  const record = readAgentTemplateRecord(workspace)
  if (record === undefined) return undefined
  const { servers, missing } = serversOf(workspace, options)
  const present = new Set((await listWorkspacePlugins(workspace)).map((plugin) => plugin.name))
  const accepted = record.plugins ?? []
  for (const name of accepted) {
    if (!present.has(name))
      missing.push(
        `plugin ${name} was accepted with the template and is no longer in the workspace`,
      )
  }
  const createdAt = Date.parse(record.createdAt)
  const jobs = record.automations.map((automation): AgentTemplateJob => {
    const job: ScheduledJob = {
      id: agentTemplateJobId(options.agentId, automation.id),
      name: automation.name,
      cron: automation.schedule.cron,
      ...(automation.schedule.timezone === undefined
        ? {}
        : { timezone: automation.schedule.timezone }),
      prompt: automation.message,
      target: { ...options.target },
      agent: options.agentId,
      createdAt: Number.isNaN(createdAt) ? 0 : createdAt,
    }
    if (automation.enabled === false)
      return { automation, job, disabled: 'the template declares it disabled' }
    if (missing.length > 0)
      return { automation, job, disabled: `a requirement is not met: ${missing.join('; ')}` }
    return { automation, job }
  })
  return {
    agentId: options.agentId,
    workspace,
    record,
    mcpServers: servers,
    plugins: accepted.filter((name) => present.has(name)),
    missing,
    jobs,
  }
}
