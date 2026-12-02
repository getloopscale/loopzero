/**
 * Sub-path entry: loopzero-remote/relay — fetch and run a self-hosted iroh relay, the production
 * path for the tunnel. The binary is n0's prebuilt `iroh-relay`, pinned by version and SHA-256;
 * it is downloaded only by an explicit call, verified before it is unpacked, and never bundled.
 */
import { type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { RemoteAccessError } from '../errors.js'

export const RELAY_VERSION = '1.5.0'

/** A prebuilt relay archive: its file name on the release and the SHA-256 it must have. */
export interface RelayAsset {
  readonly name: string
  readonly sha256: string
}

// Digests read from the GitHub release n0-computer/iroh v1.5.0 (published 2026-11-19).
const RELAY_ASSETS: Readonly<Partial<Record<string, RelayAsset>>> = {
  'linux-x64': {
    name: 'iroh-relay-v1.5.0-x86_64-unknown-linux-musl.tar.gz',
    sha256: '935892e4ad570d694f7ad2780f800077b99fd72d9a56ac982792fdd04ef631b4',
  },
  'linux-arm64': {
    name: 'iroh-relay-v1.5.0-aarch64-unknown-linux-musl.tar.gz',
    sha256: '99a14d2ff541711f1b175a15e0c1571a45f46c171d655cda29849d91d90a5c9c',
  },
  'darwin-x64': {
    name: 'iroh-relay-v1.5.0-x86_64-apple-darwin.tar.gz',
    sha256: 'e02c205d0112bccc29e8776aea792e1ba43bd453e09a430e646a6e8e8e7cb165',
  },
  'darwin-arm64': {
    name: 'iroh-relay-v1.5.0-aarch64-apple-darwin.tar.gz',
    sha256: 'cd06ef1254000891e6297550aa60b94e0c4af9162bbee36d7284fd31038432df',
  },
}

const RELEASE_BASE = `https://github.com/n0-computer/iroh/releases/download/v${RELAY_VERSION}/`
const BINARY = 'iroh-relay'

/** Fetching, verifying or unpacking the relay failed; `reason` says which. */
export class RemoteRelayFetchError extends RemoteAccessError {
  constructor(
    message: string,
    readonly reason: 'unsupported_platform' | 'download' | 'digest_mismatch' | 'unpack',
    options?: { cause?: unknown },
  ) {
    super('REMOTE_RELAY_FETCH', message, options)
    this.name = 'RemoteRelayFetchError'
  }
}

/** Why `tar` failed: its own error, what it printed, or its exit status. */
function unpackFailure(result: SpawnSyncReturns<string>): string {
  if (result.error !== undefined) return result.error.message
  const printed = result.stderr.trim()
  return printed === '' ? `tar exited ${String(result.status)}` : printed
}

/** The pinned archive for a platform; refused for a platform with no prebuilt relay. */
export function relayAssetFor(
  platform: string = process.platform,
  arch: string = process.arch,
): RelayAsset {
  const asset = RELAY_ASSETS[`${platform}-${arch}`]
  if (asset === undefined)
    throw new RemoteRelayFetchError(
      `no prebuilt iroh-relay ${RELAY_VERSION} for ${platform}-${arch}: build it with \`cargo install iroh-relay@${RELAY_VERSION}\``,
      'unsupported_platform',
    )
  return asset
}

export interface FetchRelayOptions {
  /** Where the binary goes; the result is `<dir>/iroh-relay`. */
  readonly dir: string
  readonly platform?: string
  readonly arch?: string
  /** For tests: what downloads the archive. Default the global `fetch`. */
  readonly download?: (url: string) => Promise<Uint8Array>
  /** For tests: an archive other than the pinned one. */
  readonly asset?: RelayAsset
}

async function downloadWithFetch(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Download the pinned relay for this platform, check its SHA-256, and unpack only the binary into
 * `dir`. Nothing is unpacked from an archive whose digest differs.
 */
export async function fetchRelayBinary(options: FetchRelayOptions): Promise<string> {
  const asset = options.asset ?? relayAssetFor(options.platform, options.arch)
  const url = `${RELEASE_BASE}${asset.name}`
  let archive: Uint8Array
  try {
    archive = await (options.download ?? downloadWithFetch)(url)
  } catch (error) {
    throw new RemoteRelayFetchError(
      `cannot download ${url}: ${error instanceof Error ? error.message : String(error)}`,
      'download',
      { cause: error },
    )
  }
  const digest = createHash('sha256').update(archive).digest('hex')
  if (digest !== asset.sha256)
    throw new RemoteRelayFetchError(
      `${asset.name} has SHA-256 ${digest}, expected ${asset.sha256}: refusing to unpack it`,
      'digest_mismatch',
    )
  mkdirSync(options.dir, { recursive: true })
  const staging = join(options.dir, `.relay-${process.pid}`)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging)
  try {
    const archivePath = join(staging, asset.name)
    writeFileSync(archivePath, archive)
    // The system tar, run only on an archive whose SHA-256 was checked above.
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- tar ships with every platform the relay has a build for
    const unpacked = spawnSync('tar', ['-xzf', archivePath, '-C', staging, `./${BINARY}`], {
      encoding: 'utf8',
    })
    if (unpacked.error !== undefined || unpacked.status !== 0)
      throw new RemoteRelayFetchError(
        `cannot unpack ${asset.name}: ${unpackFailure(unpacked)}`,
        'unpack',
        { cause: unpacked.error },
      )
    const binary = join(options.dir, BINARY)
    renameSync(join(staging, BINARY), binary)
    chmodSync(binary, 0o755)
    return binary
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** The relay binary in `dir`, if it was fetched. */
export function relayBinaryIn(dir: string): string | undefined {
  const binary = join(dir, BINARY)
  return existsSync(binary) ? binary : undefined
}

/**
 * The arguments to run the relay: `dev` serves plain HTTP on port 3340 for a local test; otherwise
 * a config file with TLS (see iroh-relay's own documentation for its fields).
 */
export function relayRunArgs(
  mode: { readonly dev: true } | { readonly configPath: string },
): string[] {
  return 'dev' in mode ? ['--dev'] : ['--config-path', mode.configPath]
}
