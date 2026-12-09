import { afterEach, describe, expect, it, vi } from 'vitest'

import { AgentClient } from '../../src/client/agent-client.js'
import { randomId } from '../../src/client/random-id.js'

/**
 * A page served over plain HTTP from an address other than localhost is not a secure context, and
 * browsers leave `crypto.randomUUID` undefined there while `crypto.getRandomValues` still works
 * (observed in Chrome on 2026-12-09: `isSecureContext === false`, `typeof crypto.randomUUID ===
 * 'undefined'`). The client drew its ids from `randomUUID`, so a LoopClaw WebChat opened on a LAN
 * address went blank (getloopscale/loopzero#50).
 */

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const inertTransport = (): unknown => ({
  sendMessages: () => Promise.resolve(new ReadableStream({ start: (c) => c.close() })),
})

/** Crypto as an insecure origin has it: everything but `randomUUID`. */
function withoutRandomUUID(): void {
  const real = globalThis.crypto
  const insecure = new Proxy(real, {
    get(target, key) {
      if (key === 'randomUUID') return undefined
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value
    },
  })
  vi.stubGlobal('crypto', insecure)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ids outside a secure context', () => {
  it('test_random_id_is_a_v4_uuid_without_random_uuid', () => {
    withoutRandomUUID()

    const id = randomId()

    expect(id).toMatch(UUID_V4)
  })

  it('test_random_ids_differ', () => {
    withoutRandomUUID()

    const ids = new Set(Array.from({ length: 64 }, () => randomId()))

    expect(ids.size).toBe(64)
  })

  it('test_a_client_draws_its_chat_id_without_random_uuid', () => {
    withoutRandomUUID()

    const client = new AgentClient(inertTransport() as never)

    expect(client.chatId).toMatch(UUID_V4)
  })
})
