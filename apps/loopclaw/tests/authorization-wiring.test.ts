import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PlatformName } from 'loopzero-gateway'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { PlatformBuild } from '../src/channels/channel-loop.js'
import { composeLoopClaw } from '../src/composition.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { FakeAdapter, FakeAgent, assistant, finished, messageEvent, waitFor } from './fakes.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'loopclaw-wiring-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Builders for fake adapters on `platforms`, whatever the environment configured, counting builds. */
function fakePlatforms(platforms: readonly PlatformName[]) {
  const adapters = new Map<PlatformName, FakeAdapter>()
  let built = 0
  const builders = (): PlatformBuild[] =>
    platforms.map((platform) => ({
      platform,
      build: () => {
        built += 1
        const adapter = new FakeAdapter(platform)
        adapters.set(platform, adapter)
        return adapter
      },
    }))
  return { adapters, builders, built: () => built }
}

describe('the owner policy hook in the composed app', () => {
  it('every runner the channel loop starts carries the owner policy hook', async () => {
    const platforms = fakePlatforms(['telegram', 'discord', 'slack'])
    let agentsBuilt = 0
    const { loop } = composeLoopClaw({
      env: { LOOPCLAW_OWNERS: 'telegram:owner', LOOPCLAW_STATE_DIR: dir, LOOPCLAW_WORKSPACE: dir },
      agentFactory: () => new FakeAgent({ frames: [] }),
      // A refused sender opens no chat session's agent.
      getOrCreate: async () => {
        agentsBuilt += 1
        return Object.assign(new FakeAgent({ frames: [assistant('an answer'), finished()] }), { dispose: async () => undefined })
      },
      builders: platforms.builders,
      write: () => undefined,
    })
    await loop.ready
    expect(loop.started.size).toBe(3)
    for (const [platform, adapter] of platforms.adapters) {
      await adapter.deliver(messageEvent(platform, 'hello', 'stranger'))
    }
    await waitFor(
      () => [...platforms.adapters.values()].every((adapter) => adapter.sent.length === 1),
      2000,
      'a pairing code on every platform',
    )
    expect(agentsBuilt).toBe(0)
    for (const adapter of platforms.adapters.values()) expect(adapter.sent[0]?.text).toMatch(/^Pairing code: \d{6}\./)
    await loop.stopAll()
  })

  it('says at start that an email channel admits nobody under a policy other than open', async () => {
    const email = {
      LOOPCLAW_EMAIL_ADDRESS: 'bot@example.com',
      LOOPCLAW_EMAIL_PASSWORD: 'x',
      LOOPCLAW_EMAIL_IMAP_HOST: 'imap.example.com',
      LOOPCLAW_EMAIL_SMTP_HOST: 'smtp.example.com',
    }
    const lines = (dmPolicy: string): string[] => {
      const written: string[] = []
      const { loop } = composeLoopClaw({
        env: {
          LOOPCLAW_OWNERS: 'telegram:owner',
          LOOPCLAW_STATE_DIR: dir,
          LOOPCLAW_WORKSPACE: dir,
          LOOPCLAW_DM_POLICY: dmPolicy,
          ...email,
        },
        agentFactory: () => new FakeAgent({ frames: [] }),
        builders: () => [],
        write: (line) => void written.push(line),
      })
      void loop.stopAll()
      return written
    }
    const notice =
      'email: no sender can be admitted under LOOPCLAW_DM_POLICY=pairing: its sender id is not authenticated, so its messages are dropped without a reply'
    expect(lines('pairing')).toContain(notice)
    expect(lines('allowlist')).toContain(notice.replace('pairing', 'allowlist'))
    expect(lines('open').filter((line) => line.startsWith('email:'))).toEqual([])
  })

  it('a start without LOOPCLAW_OWNERS stops before any runner is built', () => {
    const platforms = fakePlatforms(['telegram'])
    let error: unknown
    try {
      composeLoopClaw({
        env: { LOOPCLAW_STATE_DIR: dir },
        agentFactory: () => new FakeAgent({ frames: [] }),
        builders: platforms.builders,
        write: () => undefined,
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(LoopClawConfigError)
    expect((error as LoopClawConfigError).variable).toBe('LOOPCLAW_OWNERS')
    expect(platforms.built()).toBe(0)
  })
})
