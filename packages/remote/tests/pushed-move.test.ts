import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { signServerBinding } from '../src/binding.js'
import { toHex } from '../src/encoding.js'
import { RemoteBindingError } from '../src/errors.js'
import { type Handoff, signHandoff, verifyHandoff } from '../src/handoff.js'
import { followPushedMove, type RemoteTarget, readRemoteTarget } from '../src/join/index.js'
import { ed25519FromSeed, generateSeed } from '../src/keys.js'
import { createRecoveryKit, rootKeyFromKit } from '../src/recovery-kit.js'
import { buildRetargetNotice } from '../src/retarget.js'
import {
  initRemoteState,
  loadPreviousKeys,
  loadRemoteState,
  rebindRemoteState,
} from '../src/state-store.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lz-pushed-move-'))
  dirs.push(dir)
  return dir
}

/** An instance that moved once, and a device that still holds the binding from before the move. */
function movedInstance(): {
  readonly device: string
  readonly before: RemoteTarget
  readonly notice: string
  readonly handoff: Handoff
  readonly oldKey: string
  readonly oldSeed: Uint8Array
  readonly newServerKey: string
} {
  const instanceDir = tempDir()
  const { kit, instance } = initRemoteState(instanceDir, Date.now())
  const oldSeed = loadRemoteState(instanceDir).serverSeed
  const before: RemoteTarget = {
    version: 1,
    instance_id: instance.instance_id,
    root_fp: instance.root_fp,
    binding: instance.binding,
    relay_url: 'https://relay.test',
    addresses: [],
    member_id: 'm-0123456789ab',
    kind: 'member',
    role: 'viewer',
  }
  const device = tempDir()
  writeFileSync(join(device, 'target.json'), JSON.stringify(before))
  const moved = rebindRemoteState(instanceDir, kit, Date.now())
  const newServerKey = moved.instance.binding.body.server_key
  const notice = buildRetargetNotice({
    binding: moved.instance.binding,
    relay_url: 'https://relay.test',
    addresses: [],
  })
  const handoff = signHandoff(
    { instance_id: instance.instance_id, to_key: newServerKey, binding_seq: 2 },
    ed25519FromSeed(moved.previousSeed),
  )
  return {
    device,
    before,
    notice,
    handoff,
    oldKey: before.binding.body.server_key,
    oldSeed,
    newServerKey,
  }
}

describe('verifyHandoff', () => {
  it('accepts a handoff signed by the key the device trusted, naming the new key and sequence', () => {
    const from = ed25519FromSeed(generateSeed())
    const to = toHex(ed25519FromSeed(generateSeed()).publicKey)
    const instance = 'a'.repeat(32)
    const handoff = signHandoff({ instance_id: instance, to_key: to, binding_seq: 3 }, from)
    expect(
      verifyHandoff(handoff, {
        instance_id: instance,
        from_key: toHex(from.publicKey),
        to_key: to,
        binding_seq: 3,
      }),
    ).toMatchObject({ to_key: to, binding_seq: 3 })
  })

  it('refuses a handoff signed by another key, for another key, sequence or instance, or altered', () => {
    const from = ed25519FromSeed(generateSeed())
    const forger = ed25519FromSeed(generateSeed())
    const to = toHex(ed25519FromSeed(generateSeed()).publicKey)
    const instance = 'b'.repeat(32)
    const expected = {
      instance_id: instance,
      from_key: toHex(from.publicKey),
      to_key: to,
      binding_seq: 2,
    }
    const good = signHandoff({ instance_id: instance, to_key: to, binding_seq: 2 }, from)
    const forged = signHandoff({ instance_id: instance, to_key: to, binding_seq: 2 }, forger)
    // A forger who also rewrites from_key to the trusted key cannot make the signature verify.
    const relabelled = { ...forged, body: { ...forged.body, from_key: toHex(from.publicKey) } }
    const refusals = [
      () => verifyHandoff(forged, expected),
      () => verifyHandoff(relabelled, expected),
      () => verifyHandoff(good, { ...expected, to_key: toHex(forger.publicKey) }),
      () => verifyHandoff(good, { ...expected, binding_seq: 3 }),
      () => verifyHandoff(good, { ...expected, instance_id: 'c'.repeat(32) }),
      () => verifyHandoff({ ...good, signature: 'not-a-signature' }, expected),
      () =>
        verifyHandoff({ body: { ...good.body, extra: 1 }, signature: good.signature }, expected),
      () => verifyHandoff(undefined, expected),
    ]
    for (const refuse of refusals) {
      expect(refuse).toThrow(RemoteBindingError)
      try {
        refuse()
      } catch (error) {
        expect((error as RemoteBindingError).reason).toBe('bad_handoff')
      }
    }
  })
})

describe('followPushedMove', () => {
  it('takes a move pushed by the held key, signed by the root and handed off by that key', () => {
    const moved = movedInstance()
    const next = followPushedMove(moved.device, moved.oldKey, {
      type: 'retarget',
      notice: moved.notice,
      handoff: moved.handoff,
    })
    expect(next.binding.body.server_key).toBe(moved.newServerKey)
    expect(readRemoteTarget(moved.device)?.binding.body.binding_seq).toBe(2)
    expect(next.member_id).toBe(moved.before.member_id)
  })

  it('refuses a forged move and leaves the target as it was', () => {
    const moved = movedInstance()
    const unchanged = readFileSync(join(moved.device, 'target.json'), 'utf8')
    // A forger holding the old tunnel key (the reason to move) but not the recovery kit signs its
    // own binding with its own root: the device pinned the real root, so the binding fails.
    const forgerRoot = rootKeyFromKit(createRecoveryKit().text)
    const forgerKey = toHex(ed25519FromSeed(generateSeed()).publicKey)
    const forgedBinding = signServerBinding(
      {
        instance_id: moved.before.instance_id,
        server_key: forgerKey,
        binding_seq: 2,
        issued_at: 1,
      },
      forgerRoot,
    )
    const forgedNotice = buildRetargetNotice({
      binding: forgedBinding,
      relay_url: 'https://relay.test',
      addresses: [],
    })
    const forgedHandoff = signHandoff(
      { instance_id: moved.before.instance_id, to_key: forgerKey, binding_seq: 2 },
      ed25519FromSeed(moved.oldSeed),
    )
    const attempts: [string, unknown][] = [
      // The root's binding is forged.
      [moved.oldKey, { notice: forgedNotice, handoff: forgedHandoff }],
      // The binding is real, but the handoff is signed by a key the device never trusted.
      [
        moved.oldKey,
        {
          notice: moved.notice,
          handoff: signHandoff(
            { instance_id: moved.before.instance_id, to_key: moved.newServerKey, binding_seq: 2 },
            ed25519FromSeed(generateSeed()),
          ),
        },
      ],
      // The binding is real, but no handoff comes with it.
      [moved.oldKey, { notice: moved.notice }],
      // A real move, pushed over a connection from a key that is not the one held.
      [
        toHex(ed25519FromSeed(generateSeed()).publicKey),
        { notice: moved.notice, handoff: moved.handoff },
      ],
    ]
    for (const [pushedBy, message] of attempts) {
      expect(() => followPushedMove(moved.device, pushedBy, message)).toThrow(RemoteBindingError)
      expect(readFileSync(join(moved.device, 'target.json'), 'utf8')).toBe(unchanged)
    }
  })

  it('refuses the same move twice: the second is older than the binding now held', () => {
    const moved = movedInstance()
    followPushedMove(moved.device, moved.oldKey, { notice: moved.notice, handoff: moved.handoff })
    expect(() =>
      followPushedMove(moved.device, moved.newServerKey, {
        notice: moved.notice,
        handoff: moved.handoff,
      }),
    ).toThrow(/older|another key/)
  })
})

describe('previous keys after a move', () => {
  it('keeps the key moved away from until the grace ends, and none with a grace of 0', () => {
    const dir = tempDir()
    const { kit } = initRemoteState(dir, 1_000)
    const old = loadRemoteState(dir).serverSeed
    rebindRemoteState(dir, kit, 2_000, { previousKeyGraceMs: 10_000 })
    expect(loadPreviousKeys(dir, 2_000).map((key) => toHex(key.seed))).toEqual([toHex(old)])
    expect(loadPreviousKeys(dir, 12_000)).toEqual([])

    const quiet = tempDir()
    const second = initRemoteState(quiet, 1_000)
    rebindRemoteState(quiet, second.kit, 2_000, { previousKeyGraceMs: 0 })
    expect(loadPreviousKeys(quiet, 2_000)).toEqual([])
    expect(() => rebindRemoteState(quiet, second.kit, 3_000, { previousKeyGraceMs: -1 })).toThrow(
      /non-negative/,
    )
  })
})
