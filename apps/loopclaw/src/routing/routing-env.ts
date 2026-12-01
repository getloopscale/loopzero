import { isAbsolute } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import {
  type AccountRoute,
  ChannelAccountsError,
  createAccountRouter,
  parseAccountRoute,
} from 'loopzero-host/channel-accounts'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { clawRouting } from './claws.js'

/**
 * One binding rule: a platform, one of its accounts, or one peer (sender) of it, to an agent.
 * `account` omitted binds the platform's default account only, `*` every account (OC-81).
 */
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
  /** The labelled account that received it; absent for the platform's default account. */
  readonly account?: string
  /** The sender. */
  readonly peer?: string
  /** The group or channel a message was posted in; absent or `dm` for a direct message. */
  readonly channel?: { readonly id: string; readonly type: string }
}

export interface AgentRouter {
  /**
   * The profile of the agent that must answer, with OpenClaw's precedence (OC-81): a channel route
   * of the message's group or channel, then a sender route, then a route of the receiving account,
   * then a route of every account (`@*`), then the main agent.
   */
  route(message: RouteInput): AgentProfile
}

/** The router's input for a gateway message: its platform, the account that received it, its sender and its channel. */
export function routeInputOf(event: MessageEvent): RouteInput {
  const { account } = event as MessageEvent & { readonly account?: string }
  return {
    platform: event.platform,
    ...(account === undefined ? {} : { account }),
    peer: event.sender.id,
    channel: { id: event.channel.id, type: event.channel.type },
  }
}

/** A LoopClaw route as the framework's account router reads it; `asChannel` puts its peer in `channel`. */
function accountRoute(route: AgentRoute, asChannel: boolean): AccountRoute {
  if (route.platform === undefined || route.platform === '') {
    throw new ChannelAccountsError('invalid_route', `a route to ${route.agent} names no platform`, route.agent)
  }
  return {
    agent: route.agent,
    platform: route.platform,
    ...(route.account === undefined ? {} : { account: route.account }),
    ...(route.peer === undefined ? {} : asChannel ? { channel: route.peer } : { peer: route.peer }),
  }
}

/**
 * The framework's account router (`loopzero-host/channel-accounts`) over LoopClaw's agent profiles.
 * A sender route names the sender wherever they write; a channel route one group or channel.
 */
export function createAgentRouter(config: {
  readonly defaultAgent: string
  readonly agents: readonly AgentProfile[]
  readonly routes: readonly AgentRoute[]
  /** Routes that bind one group or channel (its id in `peer`) to an agent, whoever writes in it. */
  readonly channelRoutes?: readonly AgentRoute[]
}): AgentRouter {
  const profiles = new Map(config.agents.map((profile) => [profile.id, profile]))
  let router
  try {
    router = createAccountRouter({
      defaultAgent: config.defaultAgent,
      agents: config.agents.map((agent) => agent.id),
      routes: [
        ...(config.channelRoutes ?? []).map((route) => accountRoute(route, true)),
        ...config.routes.map((route) => accountRoute(route, false)),
      ],
    })
  } catch (error) {
    if (error instanceof ChannelAccountsError && error.code === 'unknown_agent') {
      throw new Error(`routing names an unconfigured agent: ${String(error.subject)}`)
    }
    throw error
  }
  return {
    route: (message) => profiles.get(router.agentFor(message))!,
  }
}

type Env = Readonly<Record<string, string | undefined>>

const ROUTES_SHAPE =
  'must be <platform>[:<peer>]=<agent> or <platform>#<channel>=<agent> pairs separated by commas, each platform optionally followed by @<account> (a lowercase account id, or * for every account)'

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
 * channel, which wins over a sender route for the messages posted there. `telegram@alerts=ops` binds
 * one labelled account (OC-81); a route with no `@<account>` binds the default account only, as in
 * OpenClaw, and `telegram@*=main` every account. Returns undefined when no route is set.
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
    let parsed: AccountRoute
    try {
      parsed = parseAccountRoute(entry)
    } catch (error) {
      if (!(error instanceof ChannelAccountsError)) throw error
      throw bad('LOOPCLAW_ROUTES', ROUTES_SHAPE)
    }
    const { agent, platform, account, peer, channel } = parsed
    const base = { agent, platform, ...(account === undefined ? {} : { account }) }
    // `<platform>[@<account>]#<channel>=<agent>`: one group or channel, whoever writes in it (OC-81).
    if (channel !== undefined) channelRoutes.push({ ...base, peer: channel })
    else routes.push({ ...base, ...(peer === undefined ? {} : { peer }) })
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
