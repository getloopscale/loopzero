/** A runtime allowlist entry of one bot account admits its sender on that account alone. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ChannelDescriptor, MessageEvent, PlatformName } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import { createChannelAccessHook, createSenderTrust } from '../../src/channel-access/index.js'
import { openRuntimeAllowlist } from '../../src/chat-commands/index.js'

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

/** A direct message from `sender`, received by `account` (absent: the default account). */
const dm = (sender: string, account?: string): MessageEvent =>
  ({
    id: 'm',
    platform: 'telegram',
    sender: { id: sender },
    channel: { id: 'c', type: 'dm' },
    text: 'hi',
    receivedAt: 0,
    ...(account === undefined ? {} : { account }),
  }) as unknown as MessageEvent

function hookOver(file: string) {
  const runtimeAllowed = openRuntimeAllowlist(file)
  const hook = createChannelAccessHook({
    policy: {
      owners: new Set(['telegram:owner']),
      allowed: new Set(),
      dmPolicy: 'allowlist',
      refusalText: 'owner only',
    },
    trust: createSenderTrust([telegram]),
    runtimeAllowed,
    clock: () => 0,
    write: () => undefined,
  })
  return { runtimeAllowed, decide: (event: MessageEvent) => hook.pre_inbound!({ event } as never) }
}

function fileIn(): string {
  const root = mkdtempSync(join(tmpdir(), 'host-account-allowlist-'))
  roots.push(root)
  return join(root, 'allowlist.json')
}

describe('the channel access hook over per-account runtime entries', () => {
  it('admits an entry of the alerts account on that account and refuses it on the default one', async () => {
    const { runtimeAllowed, decide } = hookOver(fileIn())

    await runtimeAllowed.add('telegram:guest', 'dm', 'alerts')

    expect(await decide(dm('guest', 'alerts'))).toBeUndefined()
    expect(await decide(dm('guest'))).toMatchObject({ block: true })
  })

  it('admits an entry of the default account on events that carry no account', async () => {
    const { runtimeAllowed, decide } = hookOver(fileIn())

    await runtimeAllowed.add('telegram:guest', 'dm', 'default')

    expect(await decide(dm('guest'))).toBeUndefined()
    expect(await decide(dm('guest', 'alerts'))).toMatchObject({ block: true })
  })

  it('admits an entry written before accounts on every account', async () => {
    const { runtimeAllowed, decide } = hookOver(fileIn())

    await runtimeAllowed.add('telegram:guest', 'dm')

    expect(await decide(dm('guest'))).toBeUndefined()
    expect(await decide(dm('guest', 'alerts'))).toBeUndefined()
  })
})
