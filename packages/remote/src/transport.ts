/** The application protocol a joining device speaks to redeem an invite; any key may open it. */
export const ENROLL_PROTOCOL = 'loopzero/enroll/1'
/** The application protocol of the tunnel itself; only an admitted key gets past the handshake. */
export const TUNNEL_PROTOCOL = 'loopzero/tunnel/1'

/** Application close codes. Clients match the code, never the reason text. */
export const CLOSE_CODES = {
  shutdown: 0,
  not_a_member: 1,
  revoked: 2,
  enrollment_done: 3,
  moved: 4,
  busy: 5,
  protocol_error: 6,
} as const

export type CloseName = keyof typeof CLOSE_CODES

/** One bidirectional byte stream inside a connection. `read` resolves `undefined` at the end. */
export interface RemoteStream {
  read(): Promise<Uint8Array | undefined>
  write(chunk: Uint8Array): Promise<void>
  /** End the sending half; the peer reads the end after what was written. */
  finish(): Promise<void>
  /** Abandon both halves with an application code. */
  reset(code: number): void
}

/** How a connection ended: the application code when the peer or this side closed it with one. */
export interface ConnectionEnd {
  readonly code: number | undefined
  readonly reason: string
}

/**
 * An authenticated connection: `peerKey` is the peer's Ed25519 public key in lowercase hex, proven
 * by the transport's handshake, never by anything the peer sends afterwards.
 */
export interface RemoteConnection {
  readonly peerKey: string
  readonly protocol: string
  openStream(): Promise<RemoteStream>
  /** The next stream the peer opened, or `undefined` once the connection is closed. */
  acceptStream(): Promise<RemoteStream | undefined>
  close(code: number, reason: string): void
  readonly closed: Promise<ConnectionEnd>
  /** Whether traffic currently flows through a relay or directly; `unknown` when the transport cannot tell. */
  path(): 'relay' | 'direct' | 'unknown'
}

/** Where to dial: the peer's key, and the relay and addresses that may reach it. */
export interface RemoteDialTarget {
  readonly endpointId: string
  // `| undefined` stays: a caller under exactOptionalPropertyTypes passes a link's absent relay as is.
  // eslint-disable-next-line sonarjs/no-redundant-optional
  readonly relayUrl?: string | undefined
  readonly addresses?: readonly string[]
}

/** How others can reach this endpoint, to put in an invite link. */
export interface AddressHints {
  readonly relayUrl: string | undefined
  readonly addresses: readonly string[]
}

/**
 * A peer-to-peer transport that dials by key: the seam between the remote-access protocol and a
 * concrete stack. `loopzero-remote/iroh` implements it over iroh; tests and other stacks may too.
 */
export interface RemoteTransport {
  /** This endpoint's public key, lowercase hex. */
  readonly endpointId: string
  addressHints(): AddressHints
  /** The next incoming connection, or `undefined` once the transport is closed. */
  accept(): Promise<RemoteConnection | undefined>
  connect(target: RemoteDialTarget, protocol: string): Promise<RemoteConnection>
  close(): Promise<void>
}

/** Builds a transport whose endpoint key is the Ed25519 key with this 32-byte seed. */
export type RemoteTransportFactory = (secretKey: Uint8Array) => Promise<RemoteTransport>
