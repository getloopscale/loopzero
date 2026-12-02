import { createRequire } from 'node:module'

import { RemoteTransportError } from '../errors.js'

/**
 * The part of `@number0/iroh` 1.2.0 this package calls, written from its published `index.d.ts`.
 * The package is an optional peer loaded at run time, so its types are restated here rather than
 * imported; `tests/iroh-module-shape.test.ts` checks this against the installed declarations.
 */
export interface IrohRecvStream {
  read(sizeLimit: number): Promise<number[]>
}

export interface IrohSendStream {
  writeAll(buf: number[]): Promise<void>
  finish(): Promise<void>
  reset(errorCode: bigint): Promise<void>
}

export interface IrohBiStream {
  readonly send: IrohSendStream
  readonly recv: IrohRecvStream
}

export interface IrohEndpointId {
  toString(): string
}

export interface IrohPathSnapshot {
  isSelected: boolean
  isRelay: boolean
}

export interface IrohConnection {
  alpn(): number[]
  remoteId(): IrohEndpointId
  openBi(): Promise<IrohBiStream>
  acceptBi(): Promise<IrohBiStream>
  closed(): Promise<string>
  close(errorCode: bigint, reason: number[]): void
  paths(): IrohPathSnapshot[]
}

export interface IrohAccepting {
  connect(): Promise<IrohConnection>
}

export interface IrohIncoming {
  accept(): Promise<IrohAccepting>
}

export interface IrohEndpointAddr {
  directAddresses(): string[]
  relayUrl(): string | null
}

export interface IrohEndpoint {
  id(): IrohEndpointId
  addr(): IrohEndpointAddr
  online(): Promise<void>
  connect(addr: IrohEndpointAddr, alpn: number[]): Promise<IrohConnection>
  acceptNext(): Promise<IrohIncoming | null>
  close(): Promise<void>
}

export interface IrohEndpointBuilder {
  applyMinimal(): void
  secretKey(bytes: number[]): void
  alpns(alpns: number[][]): void
  relayMode(mode: IrohRelayMode): void
  bindAddr(addr: string): void
  bind(): Promise<IrohEndpoint>
}

// A nominal stand-in: relay modes are opaque handles made by the module's own factories.
export interface IrohRelayMode {
  toString(): string
}

export interface IrohModule {
  Endpoint: { builder(): IrohEndpointBuilder }
  /**
   * `id` is the module's own `EndpointId` class, which this seam does not restate: pass what
   * `EndpointId.fromString` returned (typed `never` here so the published constructor is assignable).
   */
  EndpointAddr: new (
    id: never,
    relayUrl?: string | null,
    addresses?: string[] | null,
  ) => IrohEndpointAddr
  EndpointId: { fromString(s: string): IrohEndpointId }
  RelayMode: {
    disabled(): IrohRelayMode
    defaultMode(): IrohRelayMode
    customFromUrls(urls: string[]): IrohRelayMode
  }
}

const MODULE_NAME = '@number0/iroh'

/** Load the optional peer; a missing install is a `RemoteTransportError` saying what to install. */
export function loadIrohModule(): IrohModule {
  try {
    return createRequire(import.meta.url)(MODULE_NAME) as IrohModule
  } catch (error) {
    throw new RemoteTransportError(
      `the tunnel needs the optional peer ${MODULE_NAME}@1.2.0: install it beside loopzero-remote (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    )
  }
}
