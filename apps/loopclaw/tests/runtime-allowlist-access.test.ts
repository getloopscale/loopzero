/** `/allowlist add|remove` reaching the access policy, and the settings `/allowlist` and `/fast` read. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { openRuntimeAllowlist } from 'loopzero-host/chat-commands'
import { afterEach, describe, expect, it } from 'vitest'

import { readFastModel } from '../src/agent/fast-model.js'
import { createOwnerPolicyHook } from '../src/authorization/owner-policy-hook.js'
import { AllowlistEntryError, allowlistEntryKey, type AuthorizationPolicy } from '../src/authorization/policy.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const POLICY: AuthorizationPolicy = {
  owners: new Set(['telegram:owner']),
  dmPolicy: 'allowlist',
  groupActivation: 'mention',
  refusalText: 'owner only',
  stateDir: undefined,
  broadcastGroups: [],
  allowed: new Set(['telegram:fixed']),
}

const dm = (sender: string): MessageEvent =>
  ({ id: 'm', platform: 'telegram', sender: { id: sender }, channel: { id: 'c', type: 'dm' }, text: 'hi', receivedAt: 0 }) as unknown as MessageEvent
const inGroup = (sender: string): MessageEvent =>
  ({ id: 'm', platform: 'telegram', sender: { id: sender }, channel: { id: 'g', type: 'group' }, text: 'hi', receivedAt: 0 }) as unknown as MessageEvent

describe('the access policy with a runtime allowlist', () => {
  it('admits a sender from the next message after an owner adds them, and refuses them again once removed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-allowlist-'))
    roots.push(root)
    const runtimeAllowed = openRuntimeAllowlist(join(root, 'allowlist.json'))
    const hook = createOwnerPolicyHook({ policy: POLICY, runtimeAllowed, clock: () => 0, write: () => undefined })
    const decide = (sender: string) => hook.pre_inbound!({ event: dm(sender) } as never)

    const before = await decide('friend')
    await runtimeAllowed.add('telegram:friend', 'dm')
    const added = await decide('friend')
    await runtimeAllowed.remove('telegram:friend', 'dm')
    const removed = await decide('friend')

    expect(before).toMatchObject({ block: true })
    expect(added).toBeUndefined()
    expect(removed).toMatchObject({ block: true })
    expect(await decide('fixed')).toBeUndefined()
  })

  it('admits a direct-message entry in direct messages only, and a group entry in groups only', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-allowlist-'))
    roots.push(root)
    const runtimeAllowed = openRuntimeAllowlist(join(root, 'allowlist.json'))
    const hook = createOwnerPolicyHook({ policy: POLICY, runtimeAllowed, clock: () => 0, write: () => undefined })
    const decide = (event: MessageEvent) => hook.pre_inbound!({ event } as never)

    await runtimeAllowed.add('telegram:dm-friend', 'dm')
    await runtimeAllowed.add('telegram:group-friend', 'group')

    expect(await decide(dm('dm-friend'))).toBeUndefined()
    expect(await decide(inGroup('dm-friend'))).toEqual({ block: true })
    expect(await decide(inGroup('group-friend'))).toBeUndefined()
    expect(await decide(dm('group-friend'))).toMatchObject({ block: true, message: 'owner only' })
  })

  it('admits a LOOPCLAW_ALLOWLIST sender in direct messages and in groups', async () => {
    const hook = createOwnerPolicyHook({ policy: POLICY, clock: () => 0, write: () => undefined })

    expect(await hook.pre_inbound!({ event: dm('fixed') } as never)).toBeUndefined()
    expect(await hook.pre_inbound!({ event: inGroup('fixed') } as never)).toBeUndefined()
  })
})

describe('allowlistEntryKey', () => {
  it('keys an entry the way the access policy compares senders', () => {
    expect(allowlistEntryKey(' telegram:42 ')).toBe('telegram:42')
    expect(allowlistEntryKey('matrix:@me:example.org')).toBe('matrix:@me:example.org')
  })

  it.each(['telegram', 'telegram:', 'nowhere:1', 'sms:+15550001111', 'telegram:accessGroup:team'])('refuses %j', (entry) => {
    expect(() => allowlistEntryKey(entry)).toThrow(AllowlistEntryError)
  })

  it.each(['email:a@example.org', 'sms:+15550001111', 'imessage:+15550001111', 'raft:agent', 'irc:nick', 'nextcloud_talk:actor', 'nostr:npub1abc'])(
    'refuses %j, whose platform does not authenticate the sender, as LOOPCLAW_OWNERS does',
    (entry) => {
      expect(() => allowlistEntryKey(entry)).toThrow(/is not authenticated/)
    },
  )
})

describe('readFastModel', () => {
  it('is unset without LOOPCLAW_FAST_MODEL', () => {
    expect(readFastModel({ LOOPCLAW_MODEL: 'openrouter/a' })).toBeUndefined()
  })

  it("reads a model of LOOPCLAW_MODEL's provider", () => {
    expect(readFastModel({ LOOPCLAW_MODEL: 'openrouter/big', LOOPCLAW_FAST_MODEL: ' openrouter/small ' })).toBe('openrouter/small')
  })

  it.each([
    ['another provider', 'anthropic/small'],
    ['no provider', 'small'],
  ])('refuses a model of %s, which would run on the wrong key', (_case, fast) => {
    expect(() => readFastModel({ LOOPCLAW_MODEL: 'openrouter/big', LOOPCLAW_FAST_MODEL: fast })).toThrow(LoopClawConfigError)
  })
})
