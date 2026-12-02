import { RemoteTransportError } from '../errors.js'
import {
  type AddressHints,
  type ConnectionEnd,
  ENROLL_PROTOCOL,
  type RemoteConnection,
  type RemoteDialTarget,
  type RemoteStream,
  type RemoteTransport,
  TUNNEL_PROTOCOL,
} from '../transport.js'

import {
  type IrohBiStream,
  type IrohConnection,
  type IrohModule,
  type IrohRelayMode,
  loadIrohModule,
} from './iroh-module.js'

const READ_CHUNK_BYTES = 64 * 1024
const ONLINE_TIMEOUT_MS = 15_000
const CLOSE_CODE = /\(code (\d+)\)\s*$/

/** Which relays the endpoint may use. `disabled` is direct addresses only: for tests and closed LANs. */
export type IrohRelayChoice =
  | { readonly kind: 'n0-public' }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'disabled' }

export interface IrohEndpointOptions {
  readonly relay: IrohRelayChoice
  /** `server` registers the enrollment and tunnel protocols and accepts; `client` only dials. */
  readonly role: 'server' | 'client'
  /** `host:port` to bind; default any address, a random port. */
  readonly bindAddress?: string
  readonly log?: (line: string) => void
  /** For tests: a module other than the installed one. */
  readonly module?: IrohModule
}

const bytes = (text: string): number[] => Array.from(Buffer.from(text, 'utf8'))

function relayModeOf(iroh: IrohModule, relay: IrohRelayChoice): IrohRelayMode {
  if (relay.kind === 'disabled') return iroh.RelayMode.disabled()
  if (relay.kind === 'n0-public') return iroh.RelayMode.defaultMode()
  return iroh.RelayMode.customFromUrls([relay.url])
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function wrapStream(bi: IrohBiStream, log: (line: string) => void): RemoteStream {
  return {
    async read() {
      const chunk = await bi.recv.read(READ_CHUNK_BYTES)
      // An empty read is the peer's finish: QUIC never delivers an empty chunk otherwise.
      return chunk.length === 0 ? undefined : Uint8Array.from(chunk)
    },
    write: (chunk) => bi.send.writeAll(Array.from(chunk)),
    finish: () => bi.send.finish(),
    reset(code) {
      // Resetting a stream the peer already closed fails; that is the outcome asked for.
      bi.send.reset(BigInt(code)).catch((error: unknown) => {
        log(`remote: stream reset after close: ${describe(error)}`)
      })
    },
  }
}

function wrapConnection(conn: IrohConnection, log: (line: string) => void): RemoteConnection {
  const closed: Promise<ConnectionEnd> = conn.closed().then(
    (reason) => {
      const match = CLOSE_CODE.exec(reason)
      return { code: match === null ? undefined : Number(match[1]), reason }
    },
    (error: unknown) => ({ code: undefined, reason: describe(error) }),
  )
  return {
    peerKey: conn.remoteId().toString(),
    protocol: Buffer.from(conn.alpn()).toString('utf8'),
    openStream: async () => wrapStream(await conn.openBi(), log),
    async acceptStream() {
      try {
        return wrapStream(await conn.acceptBi(), log)
      } catch (error) {
        // `acceptBi` rejects once the connection is closed: that is the end of its streams.
        log(`remote: no more streams: ${describe(error)}`)
        return undefined
      }
    },
    close(code, reason) {
      conn.close(BigInt(code), bytes(reason))
    },
    closed,
    path() {
      const selected = conn.paths().find((path) => path.isSelected)
      if (selected === undefined) return 'unknown'
      return selected.isRelay ? 'relay' : 'direct'
    },
  }
}

/** Bind an iroh endpoint with this Ed25519 seed and wrap it as a {@link RemoteTransport}. */
export async function bindIrohTransport(
  seed: Uint8Array,
  options: IrohEndpointOptions,
): Promise<RemoteTransport> {
  const iroh = options.module ?? loadIrohModule()
  const log = options.log ?? ((): void => undefined)
  const builder = iroh.Endpoint.builder()
  // Minimal: no n0 DNS or pkarr discovery. A peer is found through the relay its dialer names.
  builder.applyMinimal()
  builder.secretKey(Array.from(seed))
  if (options.role === 'server') builder.alpns([bytes(ENROLL_PROTOCOL), bytes(TUNNEL_PROTOCOL)])
  builder.relayMode(relayModeOf(iroh, options.relay))
  if (options.bindAddress !== undefined) builder.bindAddr(options.bindAddress)
  let endpoint
  try {
    endpoint = await builder.bind()
  } catch (error) {
    throw new RemoteTransportError(`cannot bind the tunnel endpoint: ${describe(error)}`, {
      cause: error,
    })
  }
  if (options.relay.kind !== 'disabled' && options.role === 'server') {
    // A server waits for its home relay so an invite it makes can name a relay that answers.
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        endpoint.online(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`no relay answered within ${ONLINE_TIMEOUT_MS} ms`))
          }, ONLINE_TIMEOUT_MS)
        }),
      ])
    } catch (error) {
      await endpoint.close()
      throw new RemoteTransportError(
        `the tunnel endpoint cannot reach its relay: ${describe(error)}`,
        { cause: error },
      )
    } finally {
      clearTimeout(timer)
    }
  }
  const configuredRelay = options.relay.kind === 'url' ? options.relay.url : undefined
  return {
    endpointId: endpoint.id().toString(),
    addressHints(): AddressHints {
      const addr = endpoint.addr()
      const relayUrl =
        options.relay.kind === 'disabled'
          ? undefined
          : (configuredRelay ?? addr.relayUrl() ?? undefined)
      return { relayUrl, addresses: addr.directAddresses() }
    },
    async accept() {
      for (;;) {
        const incoming = await endpoint.acceptNext()
        if (incoming === null) return undefined
        try {
          return wrapConnection(await (await incoming.accept()).connect(), log)
        } catch (error) {
          // One failed handshake is that peer's problem; the endpoint keeps accepting.
          log(`remote: an incoming handshake failed: ${describe(error)}`)
        }
      }
    },
    async connect(target: RemoteDialTarget, protocol: string) {
      const addr = new iroh.EndpointAddr(
        iroh.EndpointId.fromString(target.endpointId) as never,
        target.relayUrl ?? null,
        [...(target.addresses ?? [])],
      )
      try {
        return wrapConnection(await endpoint.connect(addr, bytes(protocol)), log)
      } catch (error) {
        throw new RemoteTransportError(
          `cannot reach ${target.endpointId.slice(0, 10)}: ${describe(error)}`,
          { cause: error },
        )
      }
    },
    close: () => endpoint.close(),
  }
}
