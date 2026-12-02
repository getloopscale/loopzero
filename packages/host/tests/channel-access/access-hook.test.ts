import type {
  BaseMessageEvent,
  ChannelDescriptor,
  GatewayHook,
  HookDecision,
  MessageEvent,
  PairingStore,
  PlatformName,
  SenderIdentity,
} from 'loopzero-gateway'
import { redactSecrets } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createChannelAccessHook,
  createSenderTrust,
  describeUnservedChannels,
} from '../../src/channel-access/index.js'
import type {
  ChannelAccessHookOptions,
  ChannelAccessPolicy,
  RuntimeAllowedSenders,
} from '../../src/channel-access/index.js'
import type { AllowlistScope } from '../../src/chat-commands/index.js'

// No I/O: the clock, the log sink and the pairing store are in-memory fakes.

const HOUR_MS = 3_600_000
const CODE = '123456'
const HOOK_NAME = 'test-access'

/** A socket descriptor shaped like the published `ChannelDescriptor`, with the given sender identity. */
function descriptor(
  platform: PlatformName,
  senderIdentity: SenderIdentity | undefined,
): ChannelDescriptor {
  return {
    platform,
    transport: 'socket',
    config: [],
    ...(senderIdentity === undefined ? {} : { senderIdentity }),
    create: () => {
      throw new Error('not built in these tests')
    },
  }
}

/** Telegram and Discord authenticate their sender; e-mail does not. */
const TRUST = createSenderTrust([
  descriptor('telegram', 'authenticated'),
  descriptor('discord', 'authenticated'),
  descriptor('email', { unauthenticated: 'the From header of an e-mail' }),
])

const MESSAGES = {
  pairingCode: (code: string) => `code ${code}`,
  invalidCode: 'invalid code',
  failedSave: 'not saved',
  paired: 'paired',
  pairingOff: 'pairing off',
} as const

function policy(overrides: Partial<ChannelAccessPolicy> = {}): ChannelAccessPolicy {
  return {
    owners: new Set(['telegram:owner']),
    dmPolicy: 'pairing',
    groupActivation: 'mention',
    refusalText: 'owner only',
    stateDir: '/state',
    broadcastGroups: [],
    allowed: new Set(),
    ...overrides,
  }
}

type ApprovalResult = Awaited<ReturnType<PairingStore['approve']>>

interface FakePairing {
  readonly store: PairingStore
  readonly paired: Set<string>
  readonly approved: string[]
  readonly issued: string[]
  /** Set to make the next `issue` throw this error. */
  failNextIssue: Error | undefined
}

function fakePairing(
  result: ApprovalResult = { ok: true, platform: 'telegram', senderId: 'friend' },
): FakePairing {
  const fake: FakePairing = {
    paired: new Set(),
    approved: [],
    issued: [],
    failNextIssue: undefined,
    store: {
      issue: (platform, senderId) => {
        const failure = fake.failNextIssue
        fake.failNextIssue = undefined
        if (failure !== undefined) throw failure
        fake.issued.push(`${platform}:${senderId}`)
        return CODE
      },
      approve: async (code) => {
        fake.approved.push(code)
        return result
      },
      isPaired: (platform, senderId) => fake.paired.has(`${platform}:${senderId}`),
    },
  }
  return fake
}

interface EventShape {
  readonly sender?: string
  readonly platform?: PlatformName
  readonly channel?: BaseMessageEvent['channel']['type']
  readonly addressed?: boolean
}

/** The fields the hook reads are the published `BaseMessageEvent`'s; the platform field is not read. */
function event(text: string, shape: EventShape = {}): MessageEvent {
  const base: BaseMessageEvent = {
    id: 'm1',
    platform: shape.platform ?? 'telegram',
    sender: { id: shape.sender ?? 'stranger' },
    channel: { id: 'c1', type: shape.channel ?? 'dm' },
    text,
    receivedAt: 0,
    ...(shape.addressed === undefined ? {} : { addressed: shape.addressed }),
  }
  return base as MessageEvent
}

interface Harness {
  readonly hook: GatewayHook
  readonly lines: string[]
  run(text: string, shape?: EventShape): Promise<HookDecision | undefined>
  at(ms: number): void
}

function harness(options: Partial<ChannelAccessHookOptions> = {}): Harness {
  let now = 0
  const lines: string[] = []
  const hook = createChannelAccessHook({
    policy: policy(),
    trust: TRUST,
    name: HOOK_NAME,
    messages: MESSAGES,
    clock: () => now,
    write: (line) => {
      lines.push(line)
    },
    ...options,
  })
  return {
    hook,
    lines,
    run: async (text, shape) =>
      (await hook.pre_inbound?.({ event: event(text, shape) })) ?? undefined,
    at(ms) {
      now = ms
    },
  }
}

/** A runtime allowlist whose entries a test changes, moving the revision only when asked. */
function runtimeAllowlist(): RuntimeAllowedSenders & {
  add(scope: AllowlistScope, key: string): void
  bump(): void
} {
  const entries: Record<AllowlistScope, string[]> = { dm: [], group: [] }
  let revision = 0
  return {
    list: (scope) => [...entries[scope]],
    get revision() {
      return revision
    },
    add(scope, key) {
      entries[scope].push(key)
    },
    bump() {
      revision += 1
    },
  }
}

const SILENT = { block: true }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createChannelAccessHook: owners', () => {
  it("lets an owner's direct message and group message through", async () => {
    const { run } = harness({ pairing: fakePairing().store })
    expect(await run('hi', { sender: 'owner' })).toBeUndefined()
    expect(await run('hi', { sender: 'owner', channel: 'group' })).toBeUndefined()
  })

  it('never treats an owner key on an unauthenticated platform, or one with no platform, as an owner', async () => {
    const { run } = harness({
      policy: policy({
        owners: new Set(['email:boss@example.com', 'no-platform']),
        dmPolicy: 'allowlist',
      }),
    })
    expect(await run('hi', { sender: 'boss@example.com', platform: 'email' })).toEqual(SILENT)
    expect(await run('/approve 123456', { sender: 'boss@example.com', platform: 'email' })).toEqual(
      SILENT,
    )
  })
})

describe('createChannelAccessHook: paired and allowlisted senders', () => {
  it('lets a paired sender through in a direct message and in a group', async () => {
    const pairing = fakePairing()
    pairing.paired.add('telegram:friend')
    const { run } = harness({ pairing: pairing.store })
    expect(await run('hi', { sender: 'friend' })).toBeUndefined()
    expect(await run('hi', { sender: 'friend', channel: 'group' })).toBeUndefined()
  })

  it('does not admit a paired sender on a platform that does not authenticate its sender', async () => {
    const pairing = fakePairing()
    pairing.paired.add('email:friend@example.com')
    const { run } = harness({ pairing: pairing.store })
    expect(await run('hi', { sender: 'friend@example.com', platform: 'email' })).toEqual(SILENT)
  })

  it('lets a sender of the static allowlist through in both scopes', async () => {
    const { run } = harness({
      policy: policy({ dmPolicy: 'allowlist', allowed: new Set(['discord:ally']) }),
    })
    expect(await run('hi', { sender: 'ally', platform: 'discord' })).toBeUndefined()
    expect(
      await run('hi', { sender: 'ally', platform: 'discord', channel: 'group' }),
    ).toBeUndefined()
  })

  it('admits a runtime dm entry in direct messages only', async () => {
    const allowlist = runtimeAllowlist()
    allowlist.add('dm', 'telegram:dm-friend')
    const { run } = harness({
      policy: policy({ dmPolicy: 'allowlist' }),
      runtimeAllowed: allowlist,
    })
    expect(await run('hi', { sender: 'dm-friend' })).toBeUndefined()
    expect(await run('hi', { sender: 'dm-friend', channel: 'group' })).toEqual(SILENT)
  })

  it('admits a runtime group entry in groups only', async () => {
    const allowlist = runtimeAllowlist()
    allowlist.add('group', 'telegram:group-friend')
    const { run } = harness({
      policy: policy({ dmPolicy: 'allowlist' }),
      runtimeAllowed: allowlist,
    })
    expect(await run('hi', { sender: 'group-friend', channel: 'group' })).toBeUndefined()
    expect(await run('hi', { sender: 'group-friend' })).toEqual({
      block: true,
      message: 'owner only',
    })
  })

  it('reads the runtime allowlist again only when its revision moves', async () => {
    const allowlist = runtimeAllowlist()
    const { run, at } = harness({
      policy: policy({ dmPolicy: 'allowlist' }),
      runtimeAllowed: allowlist,
    })
    expect(await run('hi', { sender: 'late' })).toEqual({ block: true, message: 'owner only' })
    allowlist.add('dm', 'telegram:late')
    at(HOUR_MS)
    expect(await run('hi', { sender: 'late' })).toEqual({ block: true, message: 'owner only' })
    allowlist.bump()
    expect(await run('hi', { sender: 'late' })).toBeUndefined()
  })
})

describe('createChannelAccessHook: strangers under each DM policy', () => {
  it('refuses with the refusal text under allowlist, once per hour', async () => {
    const { run, at } = harness({ policy: policy({ dmPolicy: 'allowlist' }) })
    expect(await run('hi')).toEqual({ block: true, message: 'owner only' })
    expect(await run('hi')).toEqual(SILENT)
    at(HOUR_MS)
    expect(await run('hi')).toEqual({ block: true, message: 'owner only' })
  })

  it('stays silent under disabled', async () => {
    const { run } = harness({ policy: policy({ dmPolicy: 'disabled' }) })
    expect(await run('hi')).toEqual(SILENT)
  })

  it('lets a direct message through under open, and keeps a group stranger silent', async () => {
    const { run } = harness({ policy: policy({ dmPolicy: 'open' }) })
    expect(await run('hi')).toBeUndefined()
    expect(await run('hi', { channel: 'group' })).toEqual(SILENT)
  })

  it('answers a pairing request with the code under pairing, and never in a group', async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store })
    expect(await run('hi')).toEqual({ block: true, message: `code ${CODE}` })
    expect(pairing.issued).toEqual(['telegram:stranger'])
    expect(await run('hi', { sender: 'other', channel: 'group' })).toEqual(SILENT)
    expect(pairing.issued).toEqual(['telegram:stranger'])
  })

  it('refuses like allowlist under pairing when there is no pairing store', async () => {
    const { run } = harness()
    expect(await run('hi')).toEqual({ block: true, message: 'owner only' })
  })

  it('starts over after a failed issue, so the next message gets a code instead of an hour of silence', async () => {
    const pairing = fakePairing()
    pairing.failNextIssue = new Error('disk full')
    const { run, lines } = harness({ pairing: pairing.store })
    expect(await run('hi')).toEqual(SILENT)
    expect(lines).toEqual([`${HOOK_NAME}: telegram: Error: disk full`])
    expect(await run('hi again')).toEqual({ block: true, message: `code ${CODE}` })
  })
})

describe('createChannelAccessHook: /approve', () => {
  it("pairs from an owner's direct message with a code", async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store })
    expect(await run(`/approve ${CODE}`, { sender: 'owner' })).toEqual({
      block: true,
      message: 'paired',
    })
    expect(pairing.approved).toEqual([CODE])
  })

  it('answers an unknown or expired code and a failed save with their own texts', async () => {
    const unknown = harness({
      pairing: fakePairing({ ok: false, reason: 'unknown_or_expired' }).store,
    })
    expect(await unknown.run(`/approve ${CODE}`, { sender: 'owner' })).toEqual({
      block: true,
      message: 'invalid code',
    })
    const failed = harness({ pairing: fakePairing({ ok: false, reason: 'write_failed' }).store })
    expect(await failed.run(`/approve ${CODE}`, { sender: 'owner' })).toEqual({
      block: true,
      message: 'not saved',
    })
  })

  it('answers a bare /approve, or one with a malformed code, as an invalid code without asking the store', async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store })
    expect(await run('/approve', { sender: 'owner' })).toEqual({
      block: true,
      message: 'invalid code',
    })
    expect(await run('/approve 12ab56', { sender: 'owner' })).toEqual({
      block: true,
      message: 'invalid code',
    })
    expect(pairing.approved).toEqual([])
  })

  it('answers pairing off to an /approve with or without a code when there is no store', async () => {
    const { run } = harness()
    expect(await run(`/approve ${CODE}`, { sender: 'owner' })).toEqual({
      block: true,
      message: 'pairing off',
    })
    expect(await run('/approve', { sender: 'owner' })).toEqual({
      block: true,
      message: 'pairing off',
    })
  })

  it('passes a bare /approve and /approve always on when an approval is pending in that chat, and still pairs a code', async () => {
    const pairing = fakePairing()
    const pending: MessageEvent[] = []
    const { run } = harness({
      pairing: pairing.store,
      approvalPending: (pendingEvent) => {
        pending.push(pendingEvent)
        return true
      },
    })
    expect(await run('/approve', { sender: 'owner' })).toBeUndefined()
    expect(await run('/approve always', { sender: 'owner' })).toBeUndefined()
    expect(await run(`/approve ${CODE}`, { sender: 'owner' })).toEqual({
      block: true,
      message: 'paired',
    })
    expect(pending.map((pendingEvent) => pendingEvent.text)).toEqual([
      '/approve',
      '/approve always',
      `/approve ${CODE}`,
    ])
  })

  it('answers an /approve with a malformed code as an invalid code even while an approval is pending', async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store, approvalPending: () => true })
    expect(await run('/approve 12ab56', { sender: 'owner' })).toEqual({
      block: true,
      message: 'invalid code',
    })
    expect(pairing.approved).toEqual([])
  })

  it('answers a bare /approve as an invalid code when nothing is pending', async () => {
    const { run } = harness({ pairing: fakePairing().store, approvalPending: () => false })
    expect(await run('/approve', { sender: 'owner' })).toEqual({
      block: true,
      message: 'invalid code',
    })
  })

  it('passes a word that only starts like the command on as an ordinary owner message', async () => {
    const { run } = harness({ pairing: fakePairing().store })
    expect(await run('/approver', { sender: 'owner' })).toBeUndefined()
  })

  it("passes an owner's /approve in a group on to the agent without pairing anyone", async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store })
    expect(await run(`/approve ${CODE}`, { sender: 'owner', channel: 'group' })).toBeUndefined()
    expect(pairing.approved).toEqual([])
  })

  it("passes an owner's bare /approve in a group on to the agent", async () => {
    const { run } = harness({ pairing: fakePairing().store })
    expect(await run('/approve', { sender: 'owner', channel: 'group' })).toBeUndefined()
  })

  it("does not let a stranger's /approve pair anyone", async () => {
    const pairing = fakePairing()
    const { run } = harness({ pairing: pairing.store })
    expect(await run(`/approve ${CODE}`)).toEqual({ block: true, message: `code ${CODE}` })
    expect(pairing.approved).toEqual([])
  })
})

describe('createChannelAccessHook: platforms that do not authenticate their sender', () => {
  it('keeps a direct message silent under pairing and allowlist', async () => {
    expect(
      await harness({ pairing: fakePairing().store }).run('hi', {
        sender: 'a@example.com',
        platform: 'email',
      }),
    ).toEqual(SILENT)
    expect(
      await harness({ policy: policy({ dmPolicy: 'allowlist' }) }).run('hi', {
        sender: 'a@example.com',
        platform: 'email',
      }),
    ).toEqual(SILENT)
  })

  it('lets a direct message through under open, but not a group message', async () => {
    const { run } = harness({ policy: policy({ dmPolicy: 'open' }) })
    expect(await run('hi', { sender: 'a@example.com', platform: 'email' })).toBeUndefined()
    expect(
      await run('hi', { sender: 'a@example.com', platform: 'email', channel: 'group' }),
    ).toEqual(SILENT)
  })
})

describe('createChannelAccessHook: group activation is not its decision', () => {
  it.each(['mention', 'always'] as const)(
    'decides a group message the same way under %s, mentioned or not',
    async (groupActivation) => {
      const pairing = fakePairing()
      pairing.paired.add('telegram:friend')
      const { run } = harness({ policy: policy({ groupActivation }), pairing: pairing.store })
      for (const addressed of [true, false]) {
        expect(await run('hi', { sender: 'owner', channel: 'group', addressed })).toBeUndefined()
        expect(await run('hi', { sender: 'friend', channel: 'group', addressed })).toBeUndefined()
        expect(await run('hi', { sender: 'stranger', channel: 'group', addressed })).toEqual(SILENT)
      }
    },
  )
})

describe('createChannelAccessHook: failures', () => {
  it('blocks silently and logs a redacted line when its own decision throws', async () => {
    // Assembled at run time so a secret scanner does not read the fixture as a real Slack token.
    const token = ['xoxb', '123456789012-123456789012-abcdefghijklmnopqrstuvwx'].join('-')
    const reason = `Error: lookup failed with ${token}`
    const { run, lines } = harness({
      pairing: fakePairing().store,
      approvalPending: () => {
        throw new Error(`lookup failed with ${token}`)
      },
    })
    expect(await run('/approve', { sender: 'owner' })).toEqual(SILENT)
    expect(lines).toEqual([`${HOOK_NAME}: telegram: ${redactSecrets(reason)}`])
    expect(lines[0]).not.toContain(token)
  })

  it('blocks silently when the runtime allowlist cannot be read on a revision change', async () => {
    const allowlist = runtimeAllowlist()
    const failing: RuntimeAllowedSenders = {
      list: (scope) => {
        if (allowlist.revision > 0) throw new Error('allowlist unreadable')
        return allowlist.list(scope)
      },
      get revision() {
        return allowlist.revision
      },
    }
    const { run, lines } = harness({
      policy: policy({ dmPolicy: 'allowlist' }),
      runtimeAllowed: failing,
    })
    allowlist.bump()
    expect(await run('hi', { sender: 'owner' })).toEqual(SILENT)
    expect(lines).toEqual([`${HOOK_NAME}: telegram: Error: allowlist unreadable`])
  })

  it('stays silent and writes a fixed line to standard error when the log sink throws', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const pairing = fakePairing()
    pairing.failNextIssue = new Error('disk full')
    const { run } = harness({
      pairing: pairing.store,
      write: () => {
        throw new Error('sink closed')
      },
    })
    expect(await run('hi')).toEqual(SILENT)
    expect(stderr).toHaveBeenCalledWith(
      `${HOOK_NAME}: telegram: the hook failed and its log line could not be written\n`,
    )
  })

  it('writes to standard error by default, under the default name', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const pairing = fakePairing()
    pairing.failNextIssue = new Error('disk full')
    const hook = createChannelAccessHook({ policy: policy(), trust: TRUST, pairing: pairing.store })
    expect(hook.name).toBe('channel-access')
    expect(await hook.pre_inbound?.({ event: event('hi') })).toEqual(SILENT)
    expect(stderr).toHaveBeenCalledWith('channel-access: telegram: Error: disk full\n')
  })
})

describe('createChannelAccessHook: default texts', () => {
  it('keeps the default wording for every text the app leaves out', async () => {
    const hook = createChannelAccessHook({
      policy: policy(),
      trust: TRUST,
      pairing: fakePairing().store,
      messages: { paired: 'done', invalidCode: undefined },
    })
    const run = async (text: string, sender = 'stranger') =>
      hook.pre_inbound?.({ event: event(text, { sender }) })
    expect(await run('hi')).toEqual({
      block: true,
      message: `Pairing code: ${CODE}. Ask the owner to send /approve ${CODE} in a direct message.`,
    })
    expect(await run('/approve', 'owner')).toEqual({
      block: true,
      message: 'That code is not valid or has expired.',
    })
    expect(await run(`/approve ${CODE}`, 'owner')).toEqual({ block: true, message: 'done' })
  })
})

describe('describeUnservedChannels', () => {
  const skipped = [{ platform: 'slack', missing: ['APP_SLACK_BOT_TOKEN', 'APP_SLACK_APP_TOKEN'] }]
  const configured = [{ platform: 'telegram' }, { platform: 'email' }]

  it('names each skipped platform and each configured one no sender can reach under the DM policy', () => {
    expect(
      describeUnservedChannels({
        skipped,
        configured,
        dmPolicy: 'pairing',
        trust: TRUST,
        prefix: 'APP_',
      }),
    ).toEqual([
      'slack: not configured (missing APP_SLACK_BOT_TOKEN, APP_SLACK_APP_TOKEN)',
      'email: no sender can be admitted under APP_DM_POLICY=pairing: its sender id is not authenticated, so its messages are dropped without a reply',
    ])
  })

  it('names no unauthenticated platform under open, which admits its senders', () => {
    expect(
      describeUnservedChannels({
        skipped,
        configured,
        dmPolicy: 'open',
        trust: TRUST,
        prefix: 'APP_',
      }),
    ).toEqual(['slack: not configured (missing APP_SLACK_BOT_TOKEN, APP_SLACK_APP_TOKEN)'])
  })
})
