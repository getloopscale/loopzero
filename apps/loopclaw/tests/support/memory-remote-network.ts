import type {
  ConnectionEnd,
  RemoteConnection,
  RemoteDialTarget,
  RemoteStream,
  RemoteTransport,
  RemoteTransportFactory,
} from 'loopzero-remote'
import { ed25519FromSeed } from 'loopzero-remote'

/**
 * An in-process network that implements loopzero-remote's published `RemoteTransport`: endpoints
 * keyed by the public key their seed gives, connections that deliver bytes in order, and close codes
 * that reach the other side. It stands in for iroh so LoopClaw's remote access runs without the
 * native module or a relay; the tunnel over iroh itself is tested in loopzero-remote.
 */

/** A queue a reader awaits: `undefined` once the writer finished. */
class Pipe {
  private readonly chunks: Uint8Array[] = []
  private ended = false
  private wake: (() => void) | undefined

  push(chunk: Uint8Array): void {
    this.chunks.push(chunk)
    this.wake?.()
  }

  end(): void {
    this.ended = true
    this.wake?.()
  }

  async read(): Promise<Uint8Array | undefined> {
    while (this.chunks.length === 0 && !this.ended) await new Promise<void>((resolve) => (this.wake = resolve))
    return this.chunks.shift()
  }
}

function streamPair(): [RemoteStream, RemoteStream] {
  const aToB = new Pipe()
  const bToA = new Pipe()
  const side = (inbound: Pipe, outbound: Pipe): RemoteStream => ({
    read: () => inbound.read(),
    write: async (chunk) => outbound.push(Uint8Array.from(chunk)),
    finish: async () => outbound.end(),
    reset: () => {
      outbound.end()
      inbound.end()
    },
  })
  return [side(bToA, aToB), side(aToB, bToA)]
}

interface Side {
  readonly connection: RemoteConnection
  readonly incoming: RemoteStream[]
  wake: (() => void) | undefined
  end: (end: ConnectionEnd) => void
  ended: boolean
}

function connectionPair(dialerKey: string, listenerKey: string, protocol: string): [RemoteConnection, RemoteConnection] {
  const make = (peerKey: string): Side => {
    let end: (value: ConnectionEnd) => void = () => undefined
    const closed = new Promise<ConnectionEnd>((resolve) => (end = resolve))
    const side: Side = {
      incoming: [],
      wake: undefined,
      end,
      ended: false,
      connection: undefined as unknown as RemoteConnection,
    }
    Object.assign(side, {
      connection: {
        peerKey,
        protocol,
        closed,
        path: () => 'direct' as const,
        openStream: async () => {
          if (side.ended) throw new Error('the connection is closed')
          const [mine, theirs] = streamPair()
          other(side).incoming.push(theirs)
          other(side).wake?.()
          return mine
        },
        acceptStream: async () => {
          while (side.incoming.length === 0 && !side.ended) await new Promise<void>((resolve) => (side.wake = resolve))
          return side.incoming.shift()
        },
        close: (code: number, reason: string) => {
          finish(side, { code, reason: `closed locally: ${reason} (code ${String(code)})` })
          finish(other(side), { code, reason: `closed by peer: ${reason} (code ${String(code)})` })
        },
      } satisfies RemoteConnection,
    })
    return side
  }
  const dialer = make(listenerKey)
  const listener = make(dialerKey)
  const other = (side: Side): Side => (side === dialer ? listener : dialer)
  const finish = (side: Side, end: ConnectionEnd): void => {
    if (side.ended) return
    side.ended = true
    side.end(end)
    side.wake?.()
  }
  return [dialer.connection, listener.connection]
}

export interface MemoryRemoteNetwork {
  /** The factory every endpoint of this network is made with; the relay URL each one reports is fixed. */
  readonly transport: RemoteTransportFactory
}

export function createMemoryRemoteNetwork(relayUrl = 'https://relay.test/'): MemoryRemoteNetwork {
  const endpoints = new Map<string, { accept(connection: RemoteConnection): void }>()
  const transport: RemoteTransportFactory = async (seed) => {
    const key = Buffer.from(ed25519FromSeed(seed).publicKey).toString('hex')
    const queue: RemoteConnection[] = []
    let wake: (() => void) | undefined
    let closed = false
    endpoints.set(key, {
      accept(connection) {
        queue.push(connection)
        wake?.()
      },
    })
    const endpoint: RemoteTransport = {
      endpointId: key,
      addressHints: () => ({ relayUrl, addresses: [] }),
      async accept() {
        while (queue.length === 0 && !closed) await new Promise<void>((resolve) => (wake = resolve))
        return queue.shift()
      },
      async connect(target: RemoteDialTarget, protocol: string) {
        const listener = endpoints.get(target.endpointId)
        if (listener === undefined) throw new Error(`no endpoint ${target.endpointId.slice(0, 10)} on this network`)
        const [mine, theirs] = connectionPair(key, target.endpointId, protocol)
        listener.accept(theirs)
        return mine
      },
      async close() {
        closed = true
        endpoints.delete(key)
        wake?.()
      },
    }
    return endpoint
  }
  return { transport }
}
