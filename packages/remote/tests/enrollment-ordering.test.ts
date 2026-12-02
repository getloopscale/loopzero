import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { toHex } from '../src/encoding.js'
import { createMessageReader, writeMessage } from '../src/framing.js'
import { deriveProofKey, inviteProof, parseInviteLink } from '../src/invite.js'
import { ed25519FromSeed, generateSeed } from '../src/keys.js'
import { type RemoteServerOptions, startRemoteServer } from '../src/server.js'
import { initRemoteState } from '../src/state-store.js'
import {
  type ConnectionEnd,
  ENROLL_PROTOCOL,
  type RemoteConnection,
  type RemoteStream,
  type RemoteTransport,
} from '../src/transport.js'
import { verificationCode } from '../src/verification-code.js'

/**
 * An in-memory stream whose writes the test can hold: a held write has delivered its bytes but its
 * promise stays pending, which is what a real QUIC write looks like when the peer reads before the
 * sender's own completion arrives.
 */
function holdableStream(): RemoteStream & {
  deliver(bytes: Uint8Array): void
  readonly sent: RemoteStream
  holdNextWrite(): () => void
} {
  const inbound: Uint8Array[] = []
  const outbound: Uint8Array[] = []
  let wakeIn: (() => void) | undefined
  let wakeOut: (() => void) | undefined
  let hold: Promise<void> | undefined
  const take = async (
    queue: Uint8Array[],
    wait: (wake: () => void) => void,
  ): Promise<Uint8Array> => {
    while (queue.length === 0) await new Promise<void>((resolve) => wait(resolve))
    return queue.shift()!
  }
  return {
    deliver(bytes) {
      inbound.push(bytes)
      wakeIn?.()
    },
    sent: {
      read: () => take(outbound, (wake) => (wakeOut = wake)),
      write: async () => undefined,
      finish: async () => undefined,
      reset: () => undefined,
    },
    holdNextWrite() {
      let release: () => void = () => undefined
      hold = new Promise<void>((resolve) => (release = resolve))
      return release
    },
    read: () => take(inbound, (wake) => (wakeIn = wake)),
    async write(chunk) {
      outbound.push(chunk)
      wakeOut?.()
      const held = hold
      hold = undefined
      if (held !== undefined) await held
    },
    finish: async () => undefined,
    reset: () => undefined,
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A server with one enrolling device on an in-memory connection, and the device's half of the stream. */
async function enrollingDevice(grant?: RemoteServerOptions['grant']) {
  const dir = mkdtempSync(join(tmpdir(), 'lz-remote-order-'))
  dirs.push(dir)
  initRemoteState(dir, Date.now())
  const stream = holdableStream()
  let endConnection: ((end: ConnectionEnd) => void) | undefined
  const peerKey = toHex(ed25519FromSeed(generateSeed()).publicKey)
  const connection: RemoteConnection = {
    peerKey,
    protocol: ENROLL_PROTOCOL,
    openStream: async () => stream,
    acceptStream: async () => stream,
    close: (code, reason) => {
      endConnection?.({ code, reason })
    },
    closed: new Promise((resolve) => {
      endConnection = resolve
    }),
    path: () => 'direct',
  }
  let offered = false
  let stop: () => void = () => undefined
  const stopped = new Promise<void>((resolve) => (stop = resolve))
  const transport: RemoteTransport = {
    endpointId: 'b'.repeat(64),
    addressHints: () => ({ relayUrl: 'https://relay.example.org/', addresses: [] }),
    async accept() {
      if (!offered) {
        offered = true
        return connection
      }
      await stopped
      return undefined
    },
    connect: async () => Promise.reject(new Error('this transport only accepts')),
    close: async () => stop(),
  }
  const server = await startRemoteServer({
    dir,
    transport: async () => transport,
    onTunnelStream: () => undefined,
    ...(grant === undefined ? {} : { grant }),
  })
  const link = parseInviteLink(
    server.createInvite({ kind: 'node', role: 'node', label: 'node invite', ttlMs: 60_000 }).link,
  )
  const fromServer = createMessageReader(stream.sent)
  const toServer: RemoteStream = { ...stream.sent, write: async (chunk) => stream.deliver(chunk) }
  const redeem = (): Promise<void> =>
    writeMessage(toServer, {
      type: 'redeem',
      invite_id: link.invite_id,
      proof: inviteProof(deriveProofKey(link.secret), {
        instance_id: link.instance_id,
        invite_id: link.invite_id,
        peer_key: peerKey,
      }),
      label: 'build node',
    })
  const codeFor = (nonce: string): string =>
    verificationCode({
      instance_id: link.instance_id,
      invite_id: link.invite_id,
      peer_key: peerKey,
      label: 'build node',
      nonce,
    })
  return { server, stream, fromServer, redeem, codeFor }
}

const within = <T>(promise: Promise<T>, ms: number): Promise<T | string> =>
  Promise.race([
    promise,
    new Promise<string>((resolve) => setTimeout(() => resolve(`nothing within ${ms} ms`), ms)),
  ])

describe('enrollment ordering', () => {
  it('an approval that arrives before the pending write settles still reaches the device', async () => {
    const { server, stream, fromServer, redeem, codeFor } = await enrollingDevice()
    try {
      const releasePendingWrite = stream.holdNextWrite()
      await redeem()
      const pending = await fromServer.next()
      expect(pending).toMatchObject({ type: 'pending' })
      await server.approve(pending?.request_id as string, codeFor(pending?.nonce as string))
      releasePendingWrite()
      expect(await within(fromServer.next(), 2_000)).toMatchObject({
        type: 'approved',
        role: 'node',
      })
    } finally {
      await server.close()
    }
  })

  it('does not admit a member whose app grant failed, and tells the owner why', async () => {
    const { server, fromServer, redeem, codeFor } = await enrollingDevice(async () =>
      Promise.reject(new Error('the device store is full')),
    )
    try {
      await redeem()
      const pending = await fromServer.next()
      await expect(
        server.approve(pending?.request_id as string, codeFor(pending?.nonce as string)),
      ).rejects.toThrow(/the device store is full/)
      expect(server.members()).toEqual([])
      expect(await within(fromServer.next(), 2_000)).toMatchObject({
        type: 'refused',
        reason: 'grant_failed',
      })
    } finally {
      await server.close()
    }
  })
})
