import type { Duplex } from 'node:stream'

import type { MemberRecord, RemoteStreamDuplex } from 'loopzero-remote'

/** What takes a connection: a `node:http` or `node:https` server, or anything with the same event. */
export interface ConnectionSink {
  emit(event: 'connection', socket: Duplex): boolean
}

/**
 * The `onTunnelStream` for `startRemoteServer`: hand each stream to the app's HTTP server as a
 * connection. Its `remoteAddress` is `remote:<member id>`, which the app's peer header carries, so
 * no tunnel request is ever taken for a loopback one.
 */
export function remoteIngress(
  server: ConnectionSink,
): (socket: RemoteStreamDuplex, member: MemberRecord) => void {
  return (socket) => {
    server.emit('connection', socket)
  }
}
