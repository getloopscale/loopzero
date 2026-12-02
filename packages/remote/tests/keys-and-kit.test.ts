import { describe, expect, it } from 'vitest'

import { RemoteProtocolError, RemoteRecoveryKitError } from '../src/errors.js'
import { displayFingerprint, ed25519FromSeed, fingerprint, verifyEd25519 } from '../src/keys.js'
import { createRecoveryKit, parseRecoveryKit, rootKeyFromKit } from '../src/recovery-kit.js'

const SEED = new Uint8Array(32).fill(7)

describe('ed25519FromSeed', () => {
  it('signs a message that verifies under its own public key only', () => {
    const key = ed25519FromSeed(SEED)
    const other = ed25519FromSeed(new Uint8Array(32).fill(8))
    const message = new TextEncoder().encode('hello')
    const signature = key.sign(message)
    expect(signature).toHaveLength(64)
    expect(verifyEd25519(key.publicKey, message, signature)).toBe(true)
    expect(verifyEd25519(other.publicKey, message, signature)).toBe(false)
    expect(verifyEd25519(key.publicKey, new TextEncoder().encode('hellp'), signature)).toBe(false)
  })

  it('is deterministic for one seed', () => {
    expect(ed25519FromSeed(SEED).publicKey).toEqual(ed25519FromSeed(SEED).publicKey)
  })

  it('refuses a seed that is not 32 bytes and a malformed signature', () => {
    expect(() => ed25519FromSeed(new Uint8Array(31))).toThrow(RemoteProtocolError)
    const key = ed25519FromSeed(SEED)
    expect(verifyEd25519(key.publicKey, Uint8Array.of(1), new Uint8Array(10))).toBe(false)
  })
})

describe('fingerprint', () => {
  it('is the SHA-256 of the raw key in hex, shown as four groups of five', () => {
    const fp = fingerprint(new Uint8Array(32))
    expect(fp).toBe('66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925')
    const groups = displayFingerprint(fp).split('-')
    expect(groups).toHaveLength(4)
    for (const group of groups) expect(group).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}$/)
  })
})

describe('recovery kit', () => {
  it('round-trips through its text and derives the same root key', () => {
    const kit = createRecoveryKit()
    const [tag, ...groups] = kit.text.split('-')
    expect(tag).toBe('LZK1')
    expect(groups).toHaveLength(7)
    for (const group of groups) expect(group).toMatch(/^[0-9A-HJKMNP-TV-Z]{1,5}$/)
    expect(parseRecoveryKit(kit.text)).toEqual(kit.secret)
    expect(rootKeyFromKit(kit.text).publicKey).toEqual(rootKeyFromKit(kit.text).publicKey)
  })

  it('accepts lower case, spaces and the O, I and L look-alikes', () => {
    const kit = createRecoveryKit()
    const body = kit.text.slice('LZK1-'.length)
    const sloppy = `lzk1 ${body.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')}`
    expect(parseRecoveryKit(sloppy)).toEqual(kit.secret)
  })

  it('refuses a kit with a typing mistake, a wrong prefix or a wrong length', () => {
    const kit = createRecoveryKit()
    const last = kit.text.at(-1)
    const typo = kit.text.slice(0, -1) + (last === '2' ? '3' : '2')
    expect(() => parseRecoveryKit(typo)).toThrow(RemoteRecoveryKitError)
    expect(() => parseRecoveryKit(kit.text.replace('LZK1', 'LZK2'))).toThrow(RemoteRecoveryKitError)
    expect(() => parseRecoveryKit(kit.text.slice(0, -3))).toThrow(RemoteRecoveryKitError)
    expect(() => parseRecoveryKit('LZK1-UUUUU')).toThrow(RemoteRecoveryKitError)
  })

  it('derives different roots from different kits', () => {
    expect(rootKeyFromKit(createRecoveryKit().text).publicKey).not.toEqual(
      rootKeyFromKit(createRecoveryKit().text).publicKey,
    )
  })
})
