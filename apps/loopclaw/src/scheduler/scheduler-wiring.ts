// B-396 — where the framework's scheduler meets the product: the store under the workspace, a run
// port over a read-only worker agent, and a delivery port over the adapters the channel loop has
// connected. The scheduler's deliver port is the framework's `gatewayDeliverPort`.
import { join } from 'node:path'

import {
  agentRunPort,
  createJobStore,
  createScheduleInboxTool,
  createScheduler,
  createScheduleTools,
  type DeliverPort,
  jobAgentRunPort,
  type JobStore,
  type RunPort,
  SCHEDULE_INBOX_PLATFORM,
  SCHEDULE_INBOX_TARGET,
  ScheduleInbox,
  type Scheduler,
  type ScheduleTarget,
  withScheduleInbox,
} from 'loopzero-agents/tools'
import { gatewayDeliverPort } from 'loopzero-gateway-agent'
import type { CustomTool } from 'loopzero-sdk'
import type { AgentTemplateRuntime } from 'loopzero-agents/templates'
import { mcpSecretValues } from 'loopzero-agents/bridge'

import { createContainer } from '../agent-container.js'
import type { TurnAgent } from '../agent-port.js'
import { maskSecrets, type MessageEvent } from 'loopzero-gateway'
import type { ChannelLoop } from '../channels/channel-loop.js'
import type { AgentProfile } from '../routing/routing-env.js'
import { type AgentToolOptions, workerToolOptions } from '../tools/tool-registry.js'
import type { ToolSettings } from '../tools/tool-settings.js'
import { inboxFile } from './schedule-inbox.js'

/** Where the durable jobs are kept: beside `sessions.json`, in the directory the start makes with 0700. */
export function scheduleFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'schedules.json')
}

/**
 * Open the job store, synchronously so the start can refuse a malformed file (`ScheduleStoreError`)
 * before it installs anything, with no await that could let a signal pass unhandled.
 */
export function loadScheduleStore(workspace: string): JobStore {
  return createJobStore(scheduleFile(workspace))
}

/**
 * Builds one agent from tool options: the start's worker factory. `identity` names the agent a
 * template automation runs as (OC-130); absent, the instance's own.
 */
export type BuildRunAgent = (toolOptions: AgentToolOptions, identity?: AgentProfile) => TurnAgent | Promise<TurnAgent>

/**
 * A scheduled run's agent options: the read-only worker's, which hold no schedule tool, so a
 * scheduled run cannot schedule whatever its prompt says (plan D3, REQ-9 property 3).
 */
function runAgentToolOptions(tools: ToolSettings): AgentToolOptions {
  return workerToolOptions(tools)
}

/**
 * Run one prompt on a fresh worker agent inside its own request boundary, which disposes it. A run
 * that ends `error` or `cancelled`, or with no answer, is a failure naming its status or code.
 */
function createRunPort(buildRunAgent: BuildRunAgent, tools: ToolSettings, agents: ReadonlyMap<string, AgentTemplateRuntime>): RunPort {
  const { withAgent } = createContainer<TurnAgent>({
    factory: () => buildRunAgent(runAgentToolOptions(tools)),
  })
  return jobAgentRunPort({
    own: agentRunPort((work) => withAgent((agent) => work(agent))),
    forAgent: (agentId) => {
      const runtime = agents.get(agentId)
      if (runtime === undefined) return undefined
      // A template automation (OC-130): the worker's read-only tools, plus the agent's own MCP servers,
      // and its persona, skills and accepted plugins through `identity`. A chat agent gets these only in the owner's direct chat, under LOOPCLAW_TEMPLATE_OWNER_CHAT.
      const { withAgent: withTemplateAgent } = createContainer<TurnAgent>({
        factory: () =>
          buildRunAgent(
            { ...runAgentToolOptions(tools), mcpServers: { ...runtime.mcpServers } },
            { id: runtime.agentId, workspace: runtime.workspace },
          ),
      })
      return agentRunPort((work) => withTemplateAgent((agent) => work(agent)))
    },
    unknownAgent: (agentId) => `agent ${agentId} is not a template agent of LOOPCLAW_AGENTS`,
  })
}

/**
 * Deliver through the framework's `gatewayDeliverPort`, which reads the adapters connected by the
 * time of each send, so a platform that connects after the start is reached. The text is masked
 * first, as a chat reply and a broadcast answer are (OC-90). With an inbox, the `inbox` platform
 * stores the answer locally instead.
 */
function createDeliverPort(
  loop: Pick<ChannelLoop, 'started'>,
  secrets: readonly string[],
  write: (line: string) => void,
  inbox?: ScheduleInbox,
): DeliverPort {
  const gateway = gatewayDeliverPort(() => [...loop.started.values()].map(({ adapter }) => adapter), { secrets })
  if (inbox === undefined) return gateway
  return withScheduleInbox(gateway, inbox, {
    onError: (error) => write(`scheduler: ${error.message}`),
  })
}

/** A transient job the scheduler runs beside the stored ones (the heartbeat, T2.2). */
export interface TransientSchedule {
  readonly id: string
  readonly cron: string
  readonly target: { readonly platform: string; readonly channelId: string }
  readonly prompt: () => Promise<string | undefined>
}

export interface WireSchedulerOptions {
  readonly store: JobStore
  readonly loop: Pick<ChannelLoop, 'started'>
  readonly buildRunAgent: BuildRunAgent
  readonly tools: ToolSettings
  /** The platforms a job may target: the configured ones. */
  readonly platforms: readonly string[]
  /** The workspace: with it a job may also target the local `inbox` platform, so no chat platform is needed. */
  readonly workspace?: string
  readonly heartbeat?: TransientSchedule
  /** The scheduled team report (OC-142). */
  readonly teamReport?: TransientSchedule
  readonly write: (line: string) => void
  /** The configured values masked out of every delivered answer (OC-90). */
  readonly secrets?: readonly string[]
  /** The template agents whose automations `start()` schedules (OC-130), read when it runs. */
  readonly agentAutomations?: () => Promise<readonly AgentTemplateRuntime[]>
}

export interface RunningScheduler {
  readonly scheduler: Scheduler
  /** The delivery the scheduled answers use (chat platforms and the local inbox), for other background work. */
  readonly deliver: DeliverPort
  /** `schedule_job`, `list_scheduled_jobs` and `cancel_scheduled_job`, for `/control` agents only. */
  readonly scheduleTools: CustomTool[]
  /** The same three tools bound to one owner chat: its jobs answer there, and it sees only its own (#53). */
  chatScheduleTools(target: ScheduleTarget): CustomTool[]
  /** Where jobs with no chat platform answer; absent with no workspace. */
  readonly inbox: ScheduleInbox | undefined
  /**
   * Register the stored jobs and the heartbeat with the SDK `Cron`, start its timer, and print one
   * line. Does nothing once `stop()` ran, so a shutdown during the host's start leaves no timer.
   */
  start(): Promise<void>
  /** Abort in-flight runs, then remove the timers. Called before the loop stops (EC-2). */
  stop(): Promise<void>
}

/**
 * Build the scheduler, its ports and its tools. Nothing is registered until `start()`, so the host
 * can hand the tools to its `/control` agents while its own start is still synchronous.
 */
export function wireScheduler(options: WireSchedulerOptions): RunningScheduler {
  // Grows at start by the template agents' MCP env and header values, which their answers must not show.
  const secrets = [...(options.secrets ?? [])]
  const templateAgents = new Map<string, AgentTemplateRuntime>()
  const inbox =
    options.workspace === undefined
      ? undefined
      : new ScheduleInbox(inboxFile(options.workspace), { mask: (text) => maskSecrets(text, secrets) })
  const deliver = createDeliverPort(options.loop, secrets, options.write, inbox)
  const scheduler = createScheduler({
    store: options.store,
    run: createRunPort(options.buildRunAgent, options.tools, templateAgents),
    deliver,
    write: options.write,
  })
  const { heartbeat } = options
  let stopped = false
  /**
   * Each template automation, scheduled as its agent, or named with why it is not: declared
   * disabled, a requirement missing (OpenClaw's Add creates such jobs disabled too), or no inbox to
   * answer into. They are kept out of the store: the agent's workspace is their source, re-read at each start.
   */
  const addAgentAutomations = async (): Promise<void> => {
    for (const runtime of (await options.agentAutomations?.()) ?? []) {
      templateAgents.set(runtime.agentId, runtime)
      secrets.push(...mcpSecretValues(runtime.mcpServers))
      for (const { job, disabled } of runtime.jobs) {
        const reason = disabled ?? (inbox === undefined ? 'there is no local inbox to answer into (no workspace)' : undefined)
        if (reason !== undefined) {
          options.write(`scheduler: automation ${job.id} of agent ${runtime.agentId} is disabled: ${reason}`)
          continue
        }
        await scheduler.add(job, { durable: false, prompt: () => Promise.resolve(job.prompt) })
        options.write(`scheduler: automation ${job.id} of agent ${runtime.agentId} scheduled (${job.cron})`)
      }
    }
  }
  return {
    scheduler,
    deliver,
    scheduleTools: [
      ...createScheduleTools({
        scheduler,
        platforms: inbox === undefined ? options.platforms : [...options.platforms, SCHEDULE_INBOX_TARGET],
      }),
      ...(inbox === undefined ? [] : [createScheduleInboxTool(inbox)]),
    ],
    chatScheduleTools: (target) => createScheduleTools({ scheduler, target }),
    inbox,
    async start() {
      if (stopped) return
      for (const transient of [heartbeat, options.teamReport]) {
        if (transient === undefined) continue
        const job = {
          id: transient.id,
          cron: transient.cron,
          prompt: '',
          target: transient.target,
          createdAt: Date.now(),
        }
        await scheduler.add(job, { durable: false, prompt: transient.prompt })
      }
      await addAgentAutomations()
      if (stopped) return
      await scheduler.start()
      options.write(
        `scheduler: ${String(options.store.list().length)} jobs, heartbeat ${heartbeat === undefined ? 'off' : 'on'}`,
      )
    },
    stop: () => {
      stopped = true
      return scheduler.stop()
    },
  }
}

/** The inbox channel of one owner WebChat chat: `webchat-<chat id>`. */
export function webchatInboxChannel(chatId: string): string {
  return `webchat-${chatId}`
}

/**
 * Where a job an owner schedules from a chat answers (#53): that chat on a channel, and for a WebChat
 * chat, which no adapter reaches, the local inbox under the chat's id, which the page reads back.
 * `undefined` for a WebChat chat when there is no inbox (no workspace).
 */
export function ownerChatTarget(event: MessageEvent, hasInbox: boolean): ScheduleTarget | undefined {
  // `webchat` is no gateway platform: the WebChat route builds these events itself.
  if ((event.platform as string) !== 'webchat') return { platform: event.platform, channelId: event.channel.id }
  return hasInbox ? { platform: SCHEDULE_INBOX_PLATFORM, channelId: webchatInboxChannel(event.channel.id) } : undefined
}
