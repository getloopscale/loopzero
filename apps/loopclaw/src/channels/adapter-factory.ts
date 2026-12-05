import { createChannels, createFileCredentialStore } from 'loopzero-gateway'
import type { BasePlatformAdapter, CredentialStore } from 'loopzero-gateway'

import type { PlatformBuild } from './channel-loop.js'
import { emailCursorConfig } from './email-cursor-store.js'
import { MatrixAdapter } from 'loopzero-gateway-matrix'

import { descriptorFor, isBaileys, matrixEncrypts } from './platforms.js'
import type { ConfiguredPlatform } from './platforms.js'

/** Options that apply to every build, from the authorization policy. */
export interface AdapterBuildOptions {
  /** Where a WhatsApp pairing QR goes; unset leaves the package default (stderr). */
  readonly onQr?: (qr: string) => void
  /** How long the Baileys backend waits for the session to open (the QR scan); the package default is 60 s. */
  readonly connectTimeoutMs?: number
  /** `LOOPCLAW_STATE_DIR`, where the e-mail cursor is kept (OC-17); absent: read from the process environment. */
  readonly stateDir?: string
}

/**
 * The platforms whose adapter can drop an unmentioned group message itself and marks every group
 * message `addressed`. LoopClaw builds them with that gate off and decides in its own hook, per
 * group, so an owner's `/activation` can change a group's mode while the instance runs (OC-20).
 */
export const MENTION_AWARE: ReadonlySet<string> = new Set(['slack', 'mattermost', 'whatsapp', 'discord', 'matrix', 'teams'])

/** What the descriptor is given besides the environment's settings. */
function configFor(entry: ConfiguredPlatform): Readonly<Record<string, unknown>> {
  return {
    ...entry.settings,
    ...(MENTION_AWARE.has(entry.platform) ? { requireMention: false } : {}),
    // The Signal adapter names a sender by `sourceUuid`; an owner written as `signal:+5511...` matches the number.
    ...(entry.platform === 'signal' ? { senderKey: 'number' } : {}),
    // A LINE group message reaches the agent without a mention, as it did before the gateway's webhook handler served it
    // (the descriptor's default is to require one, naming a bot user id LoopClaw does not read).
    ...(entry.platform === 'line' ? { requireMention: false } : {}),
    // The Chat webhook is served by the instance's HTTP server at `/webhooks/google_chat`: the adapter opens no port.
    ...(entry.platform === 'google_chat' ? { webhook: 'external' } : {}),
  }
}

/** The file the rotated X refresh token has always been kept in; the descriptor's own key adds the user id. */
const X_TOKEN_KEY = 'x-refresh-token'

/** A store that keeps every key it is asked for under one key, so an existing deployment's token file is still read. */
function singleKey(store: CredentialStore, key: string): CredentialStore {
  return { get: () => store.get(key), set: (_key, value) => store.set(key, value) }
}

/**
 * What `create` is given besides the config. X rotates the refresh token on every refresh, so the new
 * one is kept by the gateway's file credential store as `x-refresh-token` under `LOOPCLAW_STATE_DIR`
 * (mode 0600) and wins over the environment's on the next start; without a state directory the rotated
 * token is lost on restart. Baileys gets the QR sink (else stderr) and the pairing wait.
 */
export function depsFor(
  entry: ConfiguredPlatform,
  options: AdapterBuildOptions,
  stateDir = process.env.LOOPCLAW_STATE_DIR,
): Readonly<Record<string, unknown>> | undefined {
  if (entry.platform === 'x') {
    const dir = (stateDir ?? '').trim()
    // A labelled account keeps its own rotated token (OC-81).
    const key = entry.account === undefined ? X_TOKEN_KEY : `${X_TOKEN_KEY}-${entry.account}`
    return dir === '' ? undefined : { credentialStore: singleKey(createFileCredentialStore(dir), key) }
  }
  if (entry.platform === 'whatsapp' && isBaileys(entry.settings)) {
    return {
      ...(options.onQr === undefined ? {} : { onQr: options.onQr }),
      ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
    }
  }
  return undefined
}

/**
 * The adapter of one configured platform, built from its gateway descriptor. Nothing connects; a
 * configuration the descriptor refuses throws, which fails only that platform.
 */
function buildAdapter(entry: ConfiguredPlatform, options: AdapterBuildOptions): BasePlatformAdapter {
  if (entry.platform === 'matrix' && matrixEncrypts(entry.settings)) return encryptedMatrix(entry.settings)
  const deps = depsFor(entry, options)
  const { adapters, rejected } = createChannels([
    { descriptor: descriptorFor(entry.platform, entry.settings),
      config: entry.platform === 'email' ? { ...configFor(entry), ...emailCursorConfig(entry.settings, options.stateDir ?? process.env.LOOPCLAW_STATE_DIR) } : configFor(entry),
      envPrefix: 'LOOPCLAW_',
      ...(deps === undefined ? {} : { deps }),
    },
  ])
  const [adapter] = adapters
  const [rejection] = rejected
  if (rejection !== undefined) throw rejection.error
  if (adapter === undefined) throw new Error(`${entry.platform}: no adapter was built`)
  return adapter
}

/**
 * The Matrix adapter with end-to-end encryption (OC-8). Built here rather than through the
 * descriptor, which does not take `encryption` in loopzero-gateway-matrix 0.2.0; group messages
 * reach LoopClaw's own mention gate, as `configFor` sets for every mention-aware platform.
 */
function encryptedMatrix(settings: Readonly<Record<string, string>>): BasePlatformAdapter {
  const { homeserverUrl, accessToken, userId, encryptionStoreDir, encryptionPassword } = settings
  return new MatrixAdapter({
    homeserverUrl: homeserverUrl ?? '',
    accessToken: accessToken ?? '',
    userId: userId ?? '',
    requireMention: false,
    encryption: { storeDir: encryptionStoreDir ?? '', ...(encryptionPassword === undefined ? {} : { storagePassword: encryptionPassword }) },
  })
}

/** One builder per configured account of each platform; the adapter is constructed only when the loop calls it. */
export function adapterBuilders(
  configured: readonly ConfiguredPlatform[],
  options: AdapterBuildOptions = {},
): PlatformBuild[] {
  return configured.map((entry) => ({
    platform: entry.platform,
    ...(entry.account === undefined ? {} : { account: entry.account }),
    build: () => buildAdapter(entry, options),
  }))
}
