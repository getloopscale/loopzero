import { isAbsolute } from 'node:path'

import { createAgentBindings } from 'loopzero-gateway'
import type { AgentBindingRule, MessageEvent } from 'loopzero-gateway'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { clawRouting } from './claws.js'

/** One binding rule: a platform, a bot account, or one peer (sender) of it, to an agent. The most specific rule wins. */
export interface AgentRoute {
  readonly agent: string
  readonly platform?: string
  readonly account?: string
  readonly peer?: string
}

export interface AgentProfile {
  readonly id: string
  /** The agent's own workspace directory. */
  readonly workspace: string
}

/** Where a message came from, as the router reads it. */
export interface RouteInput {
  readonly platform: string
  readonly account?: string
  /** The sender. */
  readonly peer?: string
  /** The group or channel a message was posted in; absent or `dm` for a direct message. */
  readonly channel?: { readonly id: string; readonly type: string }
}

export interface AgentRouter {
  /**
   * The profile of the agent that must answer: a channel route of the message's group or channel
   * first (OC-81), then the sender and platform routes, most specific first.
   */
  route(message: RouteInput): AgentProfile
}

/** The router's input for a gateway message: its platform, its sender and its channel. */
export function routeInputOf(event: MessageEvent): RouteInput {
  return { platform: event.platform, peer: event.sender.id, channel: { id: event.channel.id, type: event.channel.type } }
}

/**
 * The gateway's bindings choose the agent; a route names the sender, so the question is asked of a
 * direct message from that sender, as a group message's peer would be its channel instead.
 */
export function createAgentRouter(config: {
  readonly defaultAgent: string
  readonly agents: readonly AgentProfile[]
  readonly routes: readonly AgentRoute[]
  /** Routes that bind one group or channel (its id in `peer`) to an agent, whoever writes in it. */
  readonly channelRoutes?: readonly AgentRoute[]
}): AgentRouter {
  const profiles = new Map(config.agents.map((profile) => [profile.id, profile]))
  const bind = (rules: readonly AgentRoute[], defaultAgent: string) => {
    try {
      return createAgentBindings({
        defaultAgent,
        agents: config.agents.map((agent) => agent.id),
        rules: rules as readonly AgentBindingRule[],
        accountOf: (event) => (event as MessageEvent & { account?: string }).account,
      })
    } catch (error) {
      const { code, detail } = error as { code?: unknown; detail?: unknown }
      // Any other refusal (an empty rule) keeps the gateway's own message.
      if (code !== 'unknown_agent') throw error
      throw new Error(`routing names an unconfigured agent: ${String(detail)}`)
    }
  }
  const bindings = bind(config.routes, config.defaultAgent)
  // A sentinel default tells "no channel route matched" from a channel route to the default agent.
  const NO_CHANNEL_ROUTE = '\u0000none'
  const channelRoutes = config.channelRoutes ?? []
  const unknown = channelRoutes.find((route) => !profiles.has(route.agent))
  if (unknown !== undefined) throw new Error(`routing names an unconfigured agent: ${unknown.agent}`)
  const channelBindings =
    channelRoutes.length === 0
      ? undefined
      : createAgentBindings({
          defaultAgent: NO_CHANNEL_ROUTE,
          agents: [NO_CHANNEL_ROUTE, ...config.agents.map((agent) => agent.id)],
          rules: channelRoutes as readonly AgentBindingRule[],
          accountOf: (event) => (event as MessageEvent & { account?: string }).account,
        })
  return {
    route({ platform, account, peer, channel }) {
      // The gateway matches a rule's peer against the channel id of a group message.
      if (channelBindings !== undefined && channel !== undefined && channel.type !== 'dm') {
        const inChannel = channelBindings.agentFor({ platform, account, sender: { id: peer ?? '' }, channel } as unknown as MessageEvent)
        if (inChannel !== NO_CHANNEL_ROUTE) return profiles.get(inChannel)!
      }
      // A sender route names the sender wherever they write, so it is asked of a direct message from them.
      const event = {
        platform,
        account,
        sender: { id: peer ?? '' },
        channel: { id: '', type: 'dm' },
      } as unknown as MessageEvent
      return profiles.get(bindings.agentFor(event))!
    },
  }
}

type Env = Readonly<Record<string, string | undefined>>

/** The id of the instance's own agent, the one every unrouted message reaches. */
export const MAIN_AGENT = 'main'

function entries(value: string | undefined): readonly string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function bad(variable: string, detail: string): LoopClawConfigError {
  return new LoopClawConfigError(`${variable} ${detail}`, { variable })
}

/**
 * The extra agents `LOOPCLAW_AGENTS` names (`<id>=<absolute workspace>`, comma-separated), whether
 * or not a route reaches them: a template agent's automations run without one (OC-130).
 */
export function readNamedAgents(env: Env): AgentProfile[] {
  return entries(env.LOOPCLAW_AGENTS).map((entry) => {
    const at = entry.indexOf('=')
    const id = entry.slice(0, at).trim()
    const workspace = entry.slice(at + 1).trim()
    if (at < 1 || !/^\w+$/.test(id) || id === MAIN_AGENT || !isAbsolute(workspace)) {
      throw bad(
        'LOOPCLAW_AGENTS',
        'must be <id>=<absolute workspace> pairs separated by commas; the id is not "main"',
      )
    }
    return { id, workspace }
  })
}

/**
 * `LOOPCLAW_AGENTS=work=/abs/workspace,family=/abs/other` names the extra agents (each with its own
 * workspace, so its own persona files); `LOOPCLAW_ROUTES=matrix:@peer=work,slack=family` binds a
 * platform, or one peer (sender) of it, to an agent, and `discord#<channel id>=work` one group or
 * channel, which wins over a sender route for the messages posted there. Returns undefined when no
 * route is set.
 */
export function readAgentRouter(env: Env, mainWorkspace: string): AgentRouter | undefined {
  const routeEntries = entries(env.LOOPCLAW_ROUTES)
  const claws = clawRouting(env)
  if (routeEntries.length === 0 && claws.routes.length === 0) return undefined
  const agents: AgentProfile[] = [{ id: MAIN_AGENT, workspace: mainWorkspace }, ...readNamedAgents(env)]
  for (const claw of claws.agents) {
    if (agents.some((agent) => agent.id === claw.id))
      throw bad('LOOPCLAW_AGENTS', `names ${claw.id}, which an installed claw already uses`)
    agents.push(claw)
  }
  const channelRoutes: AgentRoute[] = []
  const routes: AgentRoute[] = []
  for (const entry of routeEntries) {
    const equals = entry.lastIndexOf('=')
    const target = entry.slice(0, equals).trim()
    const hash = target.indexOf('#')
    // `<platform>#<channel>=<agent>`: one group or channel, whoever writes in it (OC-81).
    if (hash >= 0) {
      const platform = target.slice(0, hash).trim()
      const channel = target.slice(hash + 1).trim()
      if (equals < 1 || platform === '' || channel === '') {
        throw bad('LOOPCLAW_ROUTES', 'must be <platform>[:<peer>]=<agent> or <platform>#<channel>=<agent> pairs separated by commas')
      }
      channelRoutes.push({ agent: entry.slice(equals + 1).trim(), platform, peer: channel })
      continue
    }
    const colon = target.indexOf(':')
    const platform = colon < 0 ? target : target.slice(0, colon)
    const peer = colon < 0 ? '' : target.slice(colon + 1)
    if (equals < 1 || platform === '' || (colon >= 0 && peer === '')) {
      throw bad('LOOPCLAW_ROUTES', 'must be <platform>[:<peer>]=<agent> or <platform>#<channel>=<agent> pairs separated by commas')
    }
    routes.push({ agent: entry.slice(equals + 1).trim(), platform, ...(peer === '' ? {} : { peer }) })
  }
  try {
    return createAgentRouter({
      defaultAgent: MAIN_AGENT,
      agents,
      routes: [...routes, ...claws.routes],
      channelRoutes,
    })
  } catch (error) {
    throw bad('LOOPCLAW_ROUTES', (error as Error).message)
  }
}
