import { Duplex } from 'node:stream'

import type { RemoteStream } from './transport.js'

/** Reset code a duplex sends when it is destroyed before its stream ended. */
const RESET_ON_DESTROY = 0

/** Ends a Node stream callback with how `work` ended. */
function settle(work: Promise<void>, callback: (error?: Error | null) => void): void {
  void work.then(
    () => {
      callback()
    },
    (error: unknown) => {
      callback(error instanceof Error ? error : new Error(String(error)))
    },
  )
}

/**
 * A Node `Duplex` over one tunnel stream, so code written for sockets (an HTTP server, a TCP
 * forward) can carry it. `remoteAddress` is what an HTTP server reports as the peer: an ingress
 * sets it to a `remote:` label so tunnel traffic never looks like loopback.
 */
export class RemoteStreamDuplex extends Duplex {
  readonly remoteAddress: string
  readonly remotePort = 0
  readonly remoteFamily = 'remote'
  private reading = false
  private ended = false

  constructor(
    private readonly stream: RemoteStream,
    remoteAddress: string,
  ) {
    super({ allowHalfOpen: true })
    this.remoteAddress = remoteAddress
  }

  override _read(): void {
    if (this.reading) return
    this.reading = true
    void this.pump()
  }

  private async pump(): Promise<void> {
    try {
      for (;;) {
        const chunk = await this.stream.read()
        if (chunk === undefined) {
          this.ended = true
          this.push(null)
          return
        }
        if (!this.push(Buffer.from(chunk))) {
          this.reading = false
          return
        }
      }
    } catch (error) {
      this.destroy(error instanceof Error ? error : new Error(String(error)))
    }
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    settle(this.stream.write(new Uint8Array(chunk)), callback)
  }

  override _final(callback: (error?: Error | null) => void): void {
    settle(this.stream.finish(), callback)
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (!this.ended || !this.writableFinished) this.stream.reset(RESET_ON_DESTROY)
    callback(error)
  }

  // An HTTP server calls these on every socket it is given; a stream has nothing to tune.
  setTimeout(_ms: number, callback?: () => void): this {
    if (callback !== undefined) this.once('timeout', callback)
    return this
  }

  setNoDelay(): this {
    return this
  }

  setKeepAlive(): this {
    return this
  }

  ref(): this {
    return this
  }

  unref(): this {
    return this
  }
}
