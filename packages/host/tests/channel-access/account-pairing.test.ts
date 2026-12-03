/** A pairing of one bot account admits its sender on that account alone, as OpenClaw scopes its store. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ChannelDescriptor, MessageEvent, PlatformName } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createChannelAccessHook,
  createSenderTrust,
  openAccountPairingStore,
} from '../../src/channel-access/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const telegram: ChannelDescriptor = {
  platform: 'telegram' as PlatformName,
  transport: 'socket',
  config: [],
  senderIdentity: 'authenticated',
  create: () => {
    throw new Error('not built in these tests')
  },
}

const dm = (sender: string, text: string, account?: string): MessageEvent =>
  ({
    id: 'm',
    platform: 'telegram',
    sender: { id: sender },
    channel: { id: 'c', type: 'dm' },
    text,
    receivedAt: 0,
    ...(account === undefined ? {} : { account }),
  }) as unknown as MessageEvent

function hookOverStore() {
  const root = mkdtempSync(join(tmpdir(), 'host-account-pairing-'))
  roots.push(root)
  const pairing = openAccountPairingStore({ dir: root })
  const hook = createChannelAccessHook({
    policy: {
      owners: new Set(['telegram:owner']),
      allowed: new Set(),
      dmPolicy: 'pairing',
      refusalText: 'owner only',
    },
    trust: createSenderTrust([telegram]),
    pairing,
    clock: () => 0,
    write: () => undefined,
  })
  return { pairing, decide: (event: MessageEvent) => hook.pre_inbound!({ event } as never) }
}

describe('the channel access hook over a per-account pairing store', () => {
  it('pairs a stranger on the account that issued their code, and keeps asking on the other account', async () => {
    const { pairing, decide } = hookOverStore()
    const asked = await decide(dm('guest', 'hello', 'alerts'))
    const code = /\d{6}/.exec((asked as { message?: string }).message ?? '')?.[0] ?? ''

    const approved = await decide(dm('owner', `/approve ${code}`))

    expect(approved).toMatchObject({ block: true, message: 'Paired.' })
    expect(pairing.isPaired('telegram', 'guest', 'alerts')).toBe(true)
    expect(await decide(dm('guest', 'hello', 'alerts'))).toBeUndefined()
    expect(await decide(dm('guest', 'hello'))).toMatchObject({ block: true })
  })

  it('refuses a sender from the next message once their pairing is removed', async () => {
    const { pairing, decide } = hookOverStore()
    await pairing.pair('telegram', 'guest', 'default')
    expect(await decide(dm('guest', 'hello'))).toBeUndefined()

    await pairing.unpair('telegram', 'guest', 'default')

    expect(await decide(dm('guest', 'hello'))).toMatchObject({ block: true })
  })
})
