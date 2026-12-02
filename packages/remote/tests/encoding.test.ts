import { describe, expect, it } from 'vitest'

import { canonicalJson, fromBase64Url, fromHex, toBase64Url, toHex } from '../src/encoding.js'
import { RemoteProtocolError } from '../src/errors.js'

describe('canonicalJson', () => {
  it('sorts object keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[3,1]},"b":1}',
    )
  })

  it('writes null, booleans and escaped strings as JSON does', () => {
    expect(canonicalJson({ n: null, t: true, f: false, s: 'a"b\n' })).toBe(
      '{"f":false,"n":null,"s":"a\\"b\\n","t":true}',
    )
  })

  it('refuses a number that is not a safe integer', () => {
    expect(() => canonicalJson({ x: 1.5 })).toThrow(RemoteProtocolError)
    expect(() => canonicalJson({ x: Number.MAX_SAFE_INTEGER + 1 })).toThrow(RemoteProtocolError)
  })

  it('refuses undefined and other values JSON cannot spell one way', () => {
    expect(() => canonicalJson({ x: undefined })).toThrow(RemoteProtocolError)
    expect(() => canonicalJson({ x: () => 1 })).toThrow(RemoteProtocolError)
    expect(() => canonicalJson(undefined)).toThrow(RemoteProtocolError)
  })
})

describe('hex', () => {
  it('round-trips lowercase hex', () => {
    expect(toHex(Uint8Array.of(0, 15, 255))).toBe('000fff')
    expect([...fromHex('000fff')]).toEqual([0, 15, 255])
  })

  it('refuses upper case, odd length, stray characters and a wrong length', () => {
    expect(() => fromHex('0F')).toThrow(RemoteProtocolError)
    expect(() => fromHex('abc')).toThrow(RemoteProtocolError)
    expect(() => fromHex('zz')).toThrow(RemoteProtocolError)
    expect(() => fromHex('00', 2)).toThrow(RemoteProtocolError)
    expect([...fromHex('0001', 2)]).toEqual([0, 1])
  })
})

describe('base64url', () => {
  it('round-trips without padding', () => {
    const bytes = Uint8Array.of(251, 255, 0, 1)
    expect(toBase64Url(bytes)).toBe('-_8AAQ')
    expect([...fromBase64Url('-_8AAQ')]).toEqual([...bytes])
  })

  it('refuses padding, standard alphabet characters and a wrong length', () => {
    expect(() => fromBase64Url('AA==')).toThrow(RemoteProtocolError)
    expect(() => fromBase64Url('+/')).toThrow(RemoteProtocolError)
    expect(() => fromBase64Url('AAAA', 2)).toThrow(RemoteProtocolError)
    expect(fromBase64Url('AAA', 2)).toHaveLength(2)
  })
})
