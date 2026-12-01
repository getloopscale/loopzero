import { createConnection, createServer, type Socket } from 'node:net'

/** A TCP proxy on 127.0.0.1 whose open connections a test can cut, as a dropped network link would. */
export interface SeverableTcpProxy {
  readonly port: number
  /** Connections accepted so far; a reconnect shows up as a higher count. */
  accepted(): number
  /** Destroy every open connection on both sides; the listener keeps accepting new ones. */
  sever(): void
  close(): Promise<void>
}

/** Forwards each connection to `target`, bytes unchanged, so TLS runs end to end through it. */
export async function startSeverableTcpProxy(target: { readonly host: string; readonly port: number }): Promise<SeverableTcpProxy> {
  const open = new Set<Socket>()
  let accepted = 0
  const server = createServer((client) => {
    accepted += 1
    const upstream = createConnection(target)
    open.add(client)
    open.add(upstream)
    for (const socket of [client, upstream]) {
      socket.on('close', () => open.delete(socket))
      // A severed or refused side ends both; the error itself is what the client under test sees.
      socket.on('error', () => {
        client.destroy()
        upstream.destroy()
      })
    }
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the proxy did not bind a TCP port')
  return {
    port: address.port,
    accepted: () => accepted,
    sever: () => {
      for (const socket of open) socket.destroy()
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy()
        server.close(() => resolve())
      }),
  }
}
