import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  RemoteProtocolError,
  RemoteRecoveryKitError,
  RemoteRelayRequiredError,
  RemoteStateError,
} from '../src/errors.js'
import { createMessageReader, MAX_MESSAGE_BYTES, writeMessage } from '../src/framing.js'
import { N0_PUBLIC_RELAY_WARNING, resolveRelay } from '../src/iroh/index.js'
import { createRecoveryKit } from '../src/recovery-kit.js'
import { buildRetargetNotice, parseRetargetNotice } from '../src/retarget.js'
import {
  deleteRemoteState,
  hasRemoteState,
  initRemoteState,
  loadRemoteState,
  rebindRemoteState,
} from '../src/state-store.js'
import type { RemoteStream } from '../src/transport.js'

describe('resolveRelay', () => {
  it('refuses no choice at all, naming both ways out', () => {
    expect(() => resolveRelay(undefined)).toThrow(RemoteRelayRequiredError)
    expect(() => resolveRelay(undefined)).toThrow(/relay URL.*'n0-public'/)
  })

  it('takes the n0 public relays only when named, and says what they are', () => {
    expect(resolveRelay('n0-public')).toEqual({ kind: 'n0-public' })
    expect(N0_PUBLIC_RELAY_WARNING).toMatch(/third party.*rate-limited.*no SLA.*development/)
  })

  it('takes an https relay URL', () => {
    expect(resolveRelay({ url: 'https://relay.example.org' })).toEqual({
      kind: 'url',
      url: 'https://relay.example.org/',
    })
  })

  it('refuses plain http unless on loopback or explicitly allowed', () => {
    expect(() => resolveRelay({ url: 'http://relay.example.org' })).toThrow(
      RemoteRelayRequiredError,
    )
    expect(resolveRelay({ url: 'http://127.0.0.1:3340' })).toEqual({
      kind: 'url',
      url: 'http://127.0.0.1:3340/',
    })
    expect(resolveRelay({ url: 'http://relay:3340', allowInsecureHttp: true })).toEqual({
      kind: 'url',
      url: 'http://relay:3340/',
    })
  })

  it('refuses a URL with credentials, a query, or that is not a URL', () => {
    expect(() => resolveRelay({ url: 'https://u:p@relay.example.org' })).toThrow(
      RemoteRelayRequiredError,
    )
    expect(() => resolveRelay({ url: 'https://relay.example.org/?a=1' })).toThrow(
      RemoteRelayRequiredError,
    )
    expect(() => resolveRelay({ url: 'relay' })).toThrow(RemoteRelayRequiredError)
  })
})

/** An in-memory stream: what one side writes, the reader reads, in chunks of `chunk` bytes. */
function memoryStream(
  chunk = 3,
): RemoteStream & { readonly bytes: () => Uint8Array; feed(data: Uint8Array): void } {
  let written = Buffer.alloc(0)
  let queue = Buffer.alloc(0)
  return {
    bytes: () => new Uint8Array(written),
    feed(data) {
      queue = Buffer.concat([queue, data])
    },
    async read() {
      // Nothing queued reads as the peer's finish.
      if (queue.length === 0) return undefined
      const out = queue.subarray(0, chunk)
      queue = queue.subarray(chunk)
      return new Uint8Array(out)
    },
    async write(data) {
      written = Buffer.concat([written, data])
    },
    async finish() {},
    reset() {},
  }
}

describe('message framing', () => {
  it('reads back what was written, across small chunks and several messages', async () => {
    const out = memoryStream()
    await writeMessage(out, { type: 'a', n: 1 })
    await writeMessage(out, { type: 'b' })
    const input = memoryStream(3)
    input.feed(out.bytes())
    const reader = createMessageReader(input)
    expect(await reader.next()).toEqual({ type: 'a', n: 1 })
    expect(await reader.next()).toEqual({ type: 'b' })
    expect(await reader.next()).toBeUndefined()
  })

  it('refuses a declared length over the limit without reading it', async () => {
    const input = memoryStream(8)
    const header = Buffer.alloc(4)
    header.writeUInt32BE(MAX_MESSAGE_BYTES + 1, 0)
    input.feed(header)
    await expect(createMessageReader(input).next()).rejects.toThrow(RemoteProtocolError)
  })

  it('refuses a message cut short, a body that is not JSON and JSON that is not an object', async () => {
    const cut = memoryStream()
    cut.feed(Uint8Array.of(0, 0, 0, 9, 123))
    await expect(createMessageReader(cut).next()).rejects.toThrow(/ended inside a message/)
    const notJson = memoryStream()
    notJson.feed(Uint8Array.of(0, 0, 0, 1, 120))
    await expect(createMessageReader(notJson).next()).rejects.toThrow(/not JSON/)
    const array = memoryStream()
    array.feed(Uint8Array.of(0, 0, 0, 2, 91, 93))
    await expect(createMessageReader(array).next()).rejects.toThrow(/not a JSON object/)
  })

  it('refuses to write a message over the limit', async () => {
    await expect(
      writeMessage(memoryStream(), { big: 'x'.repeat(MAX_MESSAGE_BYTES) }),
    ).rejects.toThrow(RemoteProtocolError)
  })
})

describe('remote state on disk', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  function dir(): string {
    const made = mkdtempSync(join(tmpdir(), 'lz-remote-state-'))
    dirs.push(made)
    return made
  }

  it('initializes once, writes private files, and never writes the kit', () => {
    const at = dir()
    const { kit } = initRemoteState(at, 1_800_000_000_000)
    expect(hasRemoteState(at)).toBe(true)
    expect(() => initRemoteState(at, 1_800_000_000_000)).toThrow(RemoteStateError)
    for (const file of ['instance.json', 'server-key', 'authority.json']) {
      expect(readFileSync(join(at, file), 'utf8')).not.toContain(kit.slice(5, 15))
    }
    expect(loadRemoteState(at).instance.binding.body.binding_seq).toBe(1)
  })

  it('refuses to load without state, and with a tunnel key the binding does not name', () => {
    expect(() => loadRemoteState(dir())).toThrow(/initialize it first/)
    const at = dir()
    initRemoteState(at, 1_800_000_000_000)
    writeFileSync(join(at, 'server-key'), '0'.repeat(64))
    expect(() => loadRemoteState(at)).toThrow(RemoteStateError)
  })

  it('refuses a kit for another instance and moves forward with the right one', () => {
    const at = dir()
    const { kit } = initRemoteState(at, 1_800_000_000_000)
    expect(() => rebindRemoteState(at, createRecoveryKit().text, 1_800_000_001_000)).toThrow(
      RemoteRecoveryKitError,
    )
    const moved = rebindRemoteState(at, kit, 1_800_000_001_000)
    expect(moved.instance.binding.body.binding_seq).toBe(2)
    expect(loadRemoteState(at).instance.binding.body.server_key).toBe(
      moved.instance.binding.body.server_key,
    )
  })

  it('finishes a move that stored its binding but stopped before switching keys', () => {
    const at = dir()
    const { kit } = initRemoteState(at, 1_800_000_000_000)
    const before = readFileSync(join(at, 'server-key'), 'utf8')
    rebindRemoteState(at, kit, 1_800_000_001_000)
    // Simulate the crash: the new key back in the staged file, the old key restored.
    renameSync(join(at, 'server-key'), join(at, 'server-key.next'))
    writeFileSync(join(at, 'server-key'), before)
    const loaded = loadRemoteState(at)
    expect(loaded.instance.binding.body.binding_seq).toBe(2)
    expect(readFileSync(join(at, 'server-key'), 'utf8')).not.toBe(before)
  })

  it('deletes the identity', () => {
    const at = dir()
    initRemoteState(at, 1_800_000_000_000)
    deleteRemoteState(at)
    expect(hasRemoteState(at)).toBe(false)
  })
})

describe('retarget notices', () => {
  it('round-trips a binding and where to reach it', () => {
    const at = mkdtempSync(join(tmpdir(), 'lz-remote-notice-'))
    try {
      initRemoteState(at, 1_800_000_000_000)
      const { binding } = loadRemoteState(at).instance
      const text = buildRetargetNotice({
        binding,
        relay_url: 'https://relay.example.org/',
        addresses: [],
      })
      expect(parseRetargetNotice(text)).toEqual({
        binding,
        relay_url: 'https://relay.example.org/',
        addresses: [],
      })
    } finally {
      rmSync(at, { recursive: true, force: true })
    }
  })

  it('refuses another scheme, an unknown field, no binding and no route', () => {
    expect(() => parseRetargetNotice('loopzero-remote://join#b=e30')).toThrow(RemoteProtocolError)
    expect(() => parseRetargetNotice('loopzero-remote://retarget#b=e30&x=1')).toThrow(
      RemoteProtocolError,
    )
    expect(() => parseRetargetNotice('loopzero-remote://retarget#relay=https%3A%2F%2Fr')).toThrow(
      RemoteProtocolError,
    )
    expect(() => parseRetargetNotice('loopzero-remote://retarget#b=e30')).toThrow(
      /neither a relay nor an address/,
    )
  })
})
