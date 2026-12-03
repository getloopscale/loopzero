import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { signServerBinding } from '../src/binding.js'
import { fromHex, toHex } from '../src/encoding.js'
import { createMessageReader, writeMessage } from '../src/framing.js'
import { signHandoff } from '../src/handoff.js'
import { bindIrohTransport } from '../src/iroh/endpoint.js'
import { openRemoteForward, type RemoteTarget, readRemoteTarget } from '../src/join/index.js'
import { ed25519FromSeed, generateSeed } from '../src/keys.js'
import { createRecoveryKit, rootKeyFromKit } from '../src/recovery-kit.js'
import { buildRetargetNotice } from '../src/retarget.js'
import { CLOSE_CODES, TUNNEL_PROTOCOL } from '../src/transport.js'
import {
  admitMember,
  type Cleanups,
  clientTransport,
  startIrohInstance,
} from './support/iroh-instance.js'

const cleanups: Cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Resolves with the target the forward holds after it followed a pushed move. */
function movedSignal(): {
  readonly onMoved: (target: RemoteTarget) => void
  readonly moved: Promise<RemoteTarget>
} {
  let onMoved: (target: RemoteTarget) => void = () => undefined
  const moved = new Promise<RemoteTarget>((resolve) => (onMoved = resolve))
  return { onMoved, moved }
}

describe('a move to new keys reaches members over the tunnel', () => {
  it('pushes the move to a connected member, which follows it with no notice by hand', async () => {
    const instance = await startIrohInstance(cleanups)
    const member = await admitMember(cleanups, instance)
    const signal = movedSignal()
    const forward = await openRemoteForward({
      dir: member.dir,
      transport: clientTransport,
      onMoved: signal.onMoved,
    })
    cleanups.push(() => forward.close())
    expect(await (await fetch(forward.url)).text()).toBe(`hello remote:${member.target.member_id}`)

    const result = await instance.server.rebind(instance.kit)

    expect(result.notified).toBe(1)
    const followed = await signal.moved
    expect(followed.binding.body.server_key).toBe(result.binding.body.server_key)
    expect(readRemoteTarget(member.dir)?.binding.body.binding_seq).toBe(2)
    await expect
      .poll(async () => (await fetch(forward.url).catch(() => undefined))?.status, {
        timeout: 20_000,
      })
      .toBe(200)
    expect(forward.path()).not.toBe('disconnected')
  }, 60_000)

  it('tells a member that was away when it next dials the key moved away from', async () => {
    const instance = await startIrohInstance(cleanups)
    const member = await admitMember(cleanups, instance)
    const result = await instance.server.rebind(instance.kit)
    expect(result.notified).toBe(0)

    const signal = movedSignal()
    const forward = await openRemoteForward({
      dir: member.dir,
      transport: clientTransport,
      onMoved: signal.onMoved,
    })
    cleanups.push(() => forward.close())
    // The first connection reaches the old key, which pushes the move and closes it.
    await fetch(forward.url).catch(() => undefined)
    expect((await signal.moved).binding.body.binding_seq).toBe(2)
    await expect
      .poll(async () => (await fetch(forward.url).catch(() => undefined))?.status, {
        timeout: 20_000,
      })
      .toBe(200)
  }, 60_000)

  it('stops the old key at once with a grace of 0, so an away member needs the notice by hand', async () => {
    const instance = await startIrohInstance(cleanups, { previousKeyGraceMs: 0 })
    const member = await admitMember(cleanups, instance)
    await instance.server.rebind(instance.kit)
    const forward = await openRemoteForward({ dir: member.dir, transport: clientTransport })
    cleanups.push(() => forward.close())
    const reached = await fetch(forward.url, { signal: AbortSignal.timeout(8_000) }).then(
      () => true,
      () => false,
    )
    expect(reached).toBe(false)
    expect(readRemoteTarget(member.dir)?.binding.body.binding_seq).toBe(1)
  }, 60_000)

  it('refuses a forged move pushed by someone holding the old tunnel key but not the recovery kit', async () => {
    const instance = await startIrohInstance(cleanups, { previousKeyGraceMs: 0 })
    const member = await admitMember(cleanups, instance)
    const oldSeed = fromHex(readFileSync(join(instance.dir, 'server-key'), 'utf8').trim(), 32)
    // The real instance moves away and lets the old key go; a forger answers on it instead.
    await instance.server.rebind(instance.kit)
    const forger = await bindIrohTransport(oldSeed, {
      relay: { kind: 'disabled' },
      role: 'server',
      bindAddress: '127.0.0.1:0',
    })
    cleanups.push(() => forger.close())
    const held = readRemoteTarget(member.dir)!
    // The network now routes the device's dial to the forger.
    writeFileSync(
      join(member.dir, 'target.json'),
      JSON.stringify({ ...held, relay_url: undefined, addresses: forger.addressHints().addresses }),
    )
    const before = readFileSync(join(member.dir, 'target.json'), 'utf8')
    const forgerKey = toHex(ed25519FromSeed(generateSeed()).publicKey)
    const forgedBinding = signServerBinding(
      { instance_id: held.instance_id, server_key: forgerKey, binding_seq: 2, issued_at: 1 },
      rootKeyFromKit(createRecoveryKit().text),
    )
    const answered = (async () => {
      const conn = await forger.accept()
      if (conn === undefined) throw new Error('the device never dialed the forger')
      expect(conn.protocol).toBe(TUNNEL_PROTOCOL)
      const stream = await conn.openStream()
      await writeMessage(stream, {
        type: 'retarget',
        notice: buildRetargetNotice({
          binding: forgedBinding,
          relay_url: undefined,
          addresses: forger.addressHints().addresses,
        }),
        handoff: signHandoff(
          { instance_id: held.instance_id, to_key: forgerKey, binding_seq: 2 },
          ed25519FromSeed(oldSeed),
        ),
      })
      await stream.finish()
      const reply = await createMessageReader(stream).next()
      conn.close(CLOSE_CODES.moved, 'moved')
      return reply
    })()
    const forward = await openRemoteForward({ dir: member.dir, transport: clientTransport })
    cleanups.push(() => forward.close())
    await fetch(forward.url, { signal: AbortSignal.timeout(8_000) }).catch(() => undefined)

    const reply = await answered
    expect(reply?.type).toBe('retarget_refused')
    expect(String(reply?.reason)).toMatch(/root this client does not trust/)
    expect(readFileSync(join(member.dir, 'target.json'), 'utf8')).toBe(before)
  }, 60_000)
})
