import { ANY_ACCOUNT, DEFAULT_ACCOUNT, isAccountId } from './accounts.js'
import { ChannelAccountsError } from './errors.js'

/**
 * One binding of messages to an agent. `account` omitted binds the platform's default account
 * only, `*` every account of the platform, any other value that one account. `peer` binds one
 * sender wherever they write; `channel` binds one group or channel, whoever writes in it.
 */
export interface AccountRoute {
  readonly agent: string
  readonly platform: string
  readonly account?: string
  readonly peer?: string
  readonly channel?: string
}

/** Where a message came from, as the router reads it. */
export interface AccountRouteInput {
  readonly platform: string
  /** The account that received it; absent is the default account. */
  readonly account?: string
  /** The sender. */
  readonly peer?: string
  /** The chat it was posted in; a `dm` chat is never matched by a channel route. */
  readonly channel?: { readonly id: string; readonly type: string }
}

/** Which rule chose the agent, from most to least specific. */
export type AccountRouteTier = 'channel' | 'peer' | 'account' | 'any-account' | 'default'

export interface AccountRouteMatch {
  readonly agent: string
  readonly tier: AccountRouteTier
  /** The rule that matched; absent when no rule did. */
  readonly route?: AccountRoute
}

export interface AccountRouter {
  /** The agent that answers a message. */
  agentFor(input: AccountRouteInput): string
  /** The agent, the precedence tier that chose it and the rule. */
  match(input: AccountRouteInput): AccountRouteMatch
}

export interface AccountRouterOptions {
  /** The agent a message no rule matches reaches. */
  readonly defaultAgent: string
  /** Agents that exist; every rule and the default must name one. */
  readonly agents: readonly string[]
  readonly routes: readonly AccountRoute[]
}

/** How well a rule's account fits the message's: an exact account, the wildcard, or not at all. */
function accountFit(route: AccountRoute, account: string): 0 | 1 | 2 {
  const bound = route.account ?? DEFAULT_ACCOUNT
  if (bound === account) return 2
  return bound === ANY_ACCOUNT ? 1 : 0
}

/** Whether a rule's platform, sender or channel fits the message; the account is weighed apart. */
function routeApplies(route: AccountRoute, input: AccountRouteInput): boolean {
  if (route.platform !== input.platform) return false
  // A channel route binds a group or channel, never a direct message.
  if (route.channel !== undefined)
    return (
      input.channel !== undefined &&
      input.channel.type !== 'dm' &&
      route.channel === input.channel.id
    )
  if (route.peer !== undefined) return input.peer !== undefined && route.peer === input.peer
  return true
}

function tierOf(route: AccountRoute): Exclude<AccountRouteTier, 'any-account' | 'default'> {
  if (route.channel !== undefined) return 'channel'
  if (route.peer !== undefined) return 'peer'
  return 'account'
}

/**
 * Bindings with OpenClaw's precedence (docs.openclaw.ai/channels/channel-routing): a channel route
 * of the message's group, then a sender route, then a route of the receiving account (a route that
 * names no account binds the default one), then a route of every account (`*`), then the default
 * agent. Inside one tier an exact account wins over `*`, and an earlier rule over a later one.
 * Throws a `ChannelAccountsError` (`unknown_agent`, `invalid_route`) at build, never per message.
 */
export function createAccountRouter(options: AccountRouterOptions): AccountRouter {
  const known = new Set(options.agents)
  if (!known.has(options.defaultAgent)) {
    throw new ChannelAccountsError(
      'unknown_agent',
      `the default agent "${options.defaultAgent}" is not configured`,
      options.defaultAgent,
    )
  }
  for (const route of options.routes) {
    if (!known.has(route.agent)) {
      throw new ChannelAccountsError(
        'unknown_agent',
        `a route names an unconfigured agent: ${route.agent}`,
        route.agent,
      )
    }
    if (route.platform === '')
      throw new ChannelAccountsError('invalid_route', 'a route names no platform')
    if (route.peer !== undefined && route.channel !== undefined) {
      throw new ChannelAccountsError(
        'invalid_route',
        `a route binds both a sender and a channel: ${route.platform}`,
      )
    }
    if (route.account === '') {
      throw new ChannelAccountsError(
        'invalid_route',
        `a route names an empty account: ${route.platform}`,
      )
    }
  }
  const routes = options.routes

  const match = (input: AccountRouteInput): AccountRouteMatch => {
    const account =
      input.account === undefined || input.account === '' ? DEFAULT_ACCOUNT : input.account
    const applies = (route: AccountRoute): boolean => routeApplies(route, input)
    for (const tier of ['channel', 'peer', 'account'] as const) {
      let best: { route: AccountRoute; fit: number } | undefined
      for (const route of routes) {
        if (tierOf(route) !== tier || !applies(route)) continue
        const fit = accountFit(route, account)
        // A route-level wildcard is its own, later tier; a sender or channel route keeps its tier with `*`.
        if (fit === 0 || (tier === 'account' && fit === 1)) continue
        if (best === undefined || fit > best.fit) best = { route, fit }
      }
      if (best !== undefined) return { agent: best.route.agent, tier, route: best.route }
    }
    const wildcard = routes.find(
      (route) => tierOf(route) === 'account' && applies(route) && accountFit(route, account) === 1,
    )
    if (wildcard !== undefined)
      return { agent: wildcard.agent, tier: 'any-account', route: wildcard }
    return { agent: options.defaultAgent, tier: 'default' }
  }
  return { match, agentFor: (input) => match(input).agent }
}

const ROUTE_SHAPE =
  'must be <platform>[@<account>][:<peer>]=<agent> or <platform>[@<account>]#<channel>=<agent>, the account a lowercase id or *'

/**
 * One route written as text: `telegram=main`, `telegram@alerts=ops`, `telegram@*=main`,
 * `slack:U123=vip`, `slack@work:U123=vip`, `discord#123=team`, `discord@bot2#123=team`. The agent
 * is after the last `=`; the account after `@` (lowercase, or `*`); a sender after `:`, a channel
 * after `#`. Throws a `ChannelAccountsError` (`invalid_route`) naming the entry.
 */
export function parseAccountRoute(entry: string): AccountRoute {
  const text = entry.trim()
  const equals = text.lastIndexOf('=')
  const agent = text.slice(equals + 1).trim()
  const target = text.slice(0, Math.max(equals, 0)).trim()
  const bad = (): ChannelAccountsError =>
    new ChannelAccountsError('invalid_route', `route "${text}" ${ROUTE_SHAPE}`, text)
  if (equals < 1 || agent === '' || target === '') throw bad()
  const { head, kind, rest } = splitTarget(target)
  const at = head.indexOf('@')
  const platform = (at < 0 ? head : head.slice(0, at)).trim()
  const account = at < 0 ? undefined : head.slice(at + 1).trim()
  if (
    platform === '' ||
    (account !== undefined && account !== ANY_ACCOUNT && !isAccountId(account))
  )
    throw bad()
  const base = { agent, platform, ...(account === undefined ? {} : { account }) }
  if (kind === undefined) return base
  if (rest === '') throw bad()
  return kind === 'channel' ? { ...base, channel: rest } : { ...base, peer: rest }
}

/** A route target split at the first `#` (a channel follows) or `:` (a sender follows); the id after it may hold either. */
function splitTarget(target: string): {
  head: string
  kind: 'channel' | 'peer' | undefined
  rest: string
} {
  const cut = target.search(/[#:]/)
  if (cut < 0) return { head: target, kind: undefined, rest: '' }
  return {
    head: target.slice(0, cut),
    kind: target[cut] === '#' ? 'channel' : 'peer',
    rest: target.slice(cut + 1).trim(),
  }
}
