import { describe, expect, it } from 'vitest'

import { signServerBinding, verifyServerBinding } from '../src/binding.js'
import { RemoteBindingError } from '../src/errors.js'
import { ed25519FromSeed, fingerprint } from '../src/keys.js'
import { toHex } from '../src/encoding.js'

const root = ed25519FromSeed(new Uint8Array(32).fill(1))
const otherRoot = ed25519FromSeed(new Uint8Array(32).fill(2))
const INSTANCE = 'a'.repeat(32)
const SERVER = 'b'.repeat(64)
const pin = { root_fp: fingerprint(root.publicKey), instance_id: INSTANCE }

function bind(seq = 1, signer = root) {
  return signServerBinding(
    { instance_id: INSTANCE, server_key: SERVER, binding_seq: seq, issued_at: 1_700_000_000 },
    signer,
  )
}

describe('verifyServerBinding', () => {
  it('accepts a binding the pinned root signed and returns its body', () => {
    const body = verifyServerBinding(bind(), pin)
    expect(body.server_key).toBe(SERVER)
    expect(body.root_key).toBe(toHex(root.publicKey))
  })

  const refusals: [string, () => unknown, string][] = [
    ['another root', () => verifyServerBinding(bind(1, otherRoot), pin), 'root_mismatch'],
    [
      'another instance',
      () => verifyServerBinding(bind(), { ...pin, instance_id: 'c'.repeat(32) }),
      'instance_mismatch',
    ],
    [
      'a lower sequence than known',
      () => verifyServerBinding(bind(2), pin, { minSeq: 3 }),
      'stale_binding',
    ],
    [
      'a server key other than the one dialed',
      () => verifyServerBinding(bind(), pin, { serverKey: 'd'.repeat(64) }),
      'server_key_mismatch',
    ],
    [
      'a tampered body',
      () => verifyServerBinding({ ...bind(), body: { ...bind().body, binding_seq: 9 } }, pin),
      'bad_signature',
    ],
    ['a value that is not a binding', () => verifyServerBinding({ body: 1 }, pin), 'bad_shape'],
  ]
  it.each(refusals)('refuses %s', (_name, run, reason) => {
    try {
      run()
      expect.unreachable('the binding was accepted')
    } catch (error) {
      expect(error).toBeInstanceOf(RemoteBindingError)
      expect((error as RemoteBindingError).reason).toBe(reason)
    }
  })

  it('accepts a sequence equal to the known one', () => {
    expect(verifyServerBinding(bind(3), pin, { minSeq: 3 }).binding_seq).toBe(3)
  })
})
