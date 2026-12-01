import { GatewayRunner, maskSecrets, redactSecrets } from 'loopzero-gateway'
import type {
  BasePlatformAdapter,
  BuiltChannel,
  ChannelDescriptor,
  GatewayHandler,
  GatewayHook,
  PlatformName,
} from 'loopzero-gateway'

import { DEFAULT_ACCOUNT, accountAdapter, channelKey } from '../channel-accounts/accounts.js'
import { ChannelAccountsError } from '../channel-accounts/errors.js'

/** One platform the assistant serves. `build` runs once, at start, and may throw: that platform is then left out. */
export interface ChannelAssistantChannel {
  readonly platform: PlatformName
  /**
   * The account this adapter signs in as, when the app runs several of one platform (see
   * `loopzero-host/channel-accounts`). Absent: the default account. A labelled account's inbound
   * events carry `account`, and its replies leave through its own adapter.
   */
  readonly account?: string
  readonly build: () => BasePlatformAdapter
  /** The gateway descriptor; present for a webhook platform, so the router can route to its adapter. */
  readonly descriptor?: ChannelDescriptor
}

/** One account of one platform that has connected. */
export interface StartedAccount {
  readonly platform: PlatformName
  readonly account: string
  readonly adapter: BasePlatformAdapter
}

/** Retry of a platform whose connect failed transiently, in the background, with doubling delays. */
export interface ChannelRetryPolicy {
  readonly initialDelayMs: number
  readonly maxDelayMs: number
  /** Retries after the first failed start. */
  readonly maxAttempts: number
}

/** The running channels: what has connected, what failed, and the one stop. */
export interface ChannelSet {
  /** The default account of each platform, as it connects, while slower ones are still connecting. */
  readonly started: ReadonlyMap<PlatformName, { readonly adapter: BasePlatformAdapter }>
  /** Every account that has connected, the default ones too, by `channelKey(platform, account)`. */
  readonly startedAccounts: ReadonlyMap<string, StartedAccount>
  /** Platforms whose default account failed. */
  readonly failed: readonly PlatformName[]
  /** Every account that failed, by `channelKey(platform, account)`. */
  readonly failedAccounts: readonly string[]
  /** Settles once every platform has connected, failed or been abandoned. */
  readonly ready: Promise<void>
  /** Stops what has started, at once, and never waits for a pending start. Safe to call twice. */
  stop(): Promise<void>
}

export interface ChannelSetOptions {
  readonly channels: readonly ChannelAssistantChannel[]
  readonly handler: GatewayHandler
  readonly hooks: readonly GatewayHook[]
  readonly secrets: readonly string[]
  readonly write: (line: string) => void
  readonly startTimeoutMs: number
  readonly retry?: ChannelRetryPolicy
  /** Receives each adapter paired with its descriptor, as it is built, with the account it serves. */
  readonly onBuilt: (built: BuiltChannel, account: string) => void
}

/** The channels grouped by account, refusing a platform given twice for one account. */
function byAccount(
  channels: readonly ChannelAssistantChannel[],
): Map<string, ChannelAssistantChannel[]> {
  const groups = new Map<string, ChannelAssistantChannel[]>()
  const seen = new Set<string>()
  for (const channel of channels) {
    const account = channel.account ?? DEFAULT_ACCOUNT
    const key = channelKey(channel.platform, account)
    if (seen.has(key)) {
      throw new ChannelAccountsError('duplicate_account', `${key} is given twice`, key)
    }
    seen.add(key)
    groups.set(account, [...(groups.get(account) ?? []), channel])
  }
  return groups
}

/**
 * `GatewayRunner` over every adapter that builds: one platform that cannot connect silences only
 * itself. Each account runs its own runner, so a runner holds one adapter per platform and every
 * state it reports names one account; the hooks and the handler are shared. Throws a
 * `ChannelAccountsError` for a platform given twice for one account.
 */
export function startChannels(options: ChannelSetOptions): ChannelSet {
  const groups = byAccount(options.channels)
  const started = new Map<PlatformName, { readonly adapter: BasePlatformAdapter }>()
  const startedAccounts = new Map<string, StartedAccount>()
  const failed: PlatformName[] = []
  const failedAccounts: string[] = []
  let stopping = false
  let stopped: Promise<void> | undefined

  // Configured values are masked BEFORE `redactSecrets`: it shortens some shapes to a head and a
  // tail, after which the whole value is no longer there to find.
  const describe = (error: unknown): string =>
    redactSecrets(
      maskSecrets(error instanceof Error ? error.message : String(error), options.secrets),
    )
  const fail = (platform: PlatformName, account: string, line: string): void => {
    const key = channelKey(platform, account)
    if (!failedAccounts.includes(key)) failedAccounts.push(key)
    if (account === DEFAULT_ACCOUNT && !failed.includes(platform)) failed.push(platform)
    options.write(line)
  }

  const runners: GatewayRunner[] = []
  const starts: Promise<void>[] = []
  for (const [account, channels] of groups) {
    const adapters: BasePlatformAdapter[] = []
    for (const { platform, build, descriptor } of channels) {
      try {
        const adapter = accountAdapter(build(), account)
        adapters.push(adapter)
        if (descriptor !== undefined) options.onBuilt({ descriptor, adapter }, account)
      } catch (error) {
        fail(
          platform,
          account,
          `${channelKey(platform, account)}: start failed: ${describe(error)}`,
        )
      }
    }
    const byPlatform = new Map(adapters.map((adapter) => [adapter.platform, adapter] as const))

    const onState = (platform: PlatformName, state: string, reason: string | undefined): void => {
      if (stopping) return
      const key = channelKey(platform, account)
      if (state === 'connected') {
        const adapter = byPlatform.get(platform)
        if (adapter === undefined) return
        startedAccounts.set(key, { platform, account, adapter })
        if (account === DEFAULT_ACCOUNT) {
          started.set(platform, { adapter })
          const index = failed.indexOf(platform)
          if (index >= 0) failed.splice(index, 1)
        }
        const at = failedAccounts.indexOf(key)
        if (at >= 0) failedAccounts.splice(at, 1)
        options.write(`${key}: connected`)
      } else if (state === 'failed') {
        fail(platform, account, `${key}: start failed: ${describe(reason ?? '')}`)
      } else if (state === 'timed_out') {
        fail(
          platform,
          account,
          `${key}: start timed out after ${String(options.startTimeoutMs)} ms`,
        )
      } else {
        const attempt = /attempt (\d+) in (\d+)ms/.exec(reason ?? '')
        options.write(
          attempt === null || options.retry === undefined
            ? `${key}: ${describe(reason ?? 'retrying')}`
            : `${key}: retry ${attempt[1]}/${String(options.retry.maxAttempts)} in ${attempt[2]} ms`,
        )
      }
    }

    const runner = new GatewayRunner({
      adapters,
      handler: options.handler,
      hooks: options.hooks,
      connectFailure: 'isolate',
      connectTimeoutMs: options.startTimeoutMs,
      secrets: options.secrets,
      ...(options.retry === undefined ? {} : { reconnect: { ...options.retry, retryFalse: true } }),
      onAdapterState: onState,
    })
    runners.push(runner)
    starts.push(
      runner.start().then(
        () => undefined,
        (error: unknown) => {
          for (const adapter of adapters)
            fail(
              adapter.platform,
              account,
              `${channelKey(adapter.platform, account)}: start failed: ${describe(error)}`,
            )
        },
      ),
    )
  }
  const ready = Promise.all(starts).then(() => undefined)

  return {
    started,
    startedAccounts,
    failed,
    failedAccounts,
    ready,
    stop() {
      stopped ??= (async () => {
        stopping = true
        // A stopped platform is no longer started: a route that looks it up answers 503.
        started.clear()
        startedAccounts.clear()
        await Promise.all(
          runners.map((runner) =>
            runner.stop().catch((error: unknown) => {
              options.write(`stop failed: ${describe(error)}`)
            }),
          ),
        )
      })()
      return stopped
    },
  }
}
