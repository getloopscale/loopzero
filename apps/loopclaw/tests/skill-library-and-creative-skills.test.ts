import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { LocalSandbox } from 'loopzero-agents/sandbox'
import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import { creativeSkillDirs } from '../src/skills/creative.js'
import { readPersonalLibraries } from '../src/skills/personal-library.js'
import { autoReviewTools } from '../src/tools/auto-review-tool.js'

function workspace(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-library-')))
}

function event(platform: string, sender: string, type: 'dm' | 'group' = 'dm'): MessageEvent {
  return {
    id: 'm',
    platform,
    sender: { id: sender },
    channel: { id: type === 'dm' ? `dm-${sender}` : 'room', type },
    text: 'hi',
    receivedAt: 0,
    [platform]: { raw: null },
  } as unknown as MessageEvent
}

const toolNames = (options: AgentOptions | undefined): string[] => (options?.tools ?? []).map((tool) => (tool as { name: string }).name)

describe('readPersonalLibraries (OC-140)', () => {
  it('is off when LOOPCLAW_SKILL_LIBRARY is unset', () => {
    expect(readPersonalLibraries({}, workspace(), 'per-channel-peer')).toBeUndefined()
  })

  it('refuses the start under LOOPCLAW_DM_SCOPE=main, where a library could not stay personal', () => {
    expect(() => readPersonalLibraries({ LOOPCLAW_SKILL_LIBRARY: 'on' }, workspace(), 'main')).toThrow(LoopClawConfigError)
  })

  it('gives a library to a direct message on an authenticated platform only', () => {
    const libraryOf = readPersonalLibraries({ LOOPCLAW_SKILL_LIBRARY: 'on', LOOPCLAW_STATE_DIR: workspace() }, workspace(), 'per-channel-peer')!
    expect(libraryOf(event('telegram', '42'))).toBeDefined()
    expect(libraryOf(event('telegram', '42', 'group'))).toBeUndefined()
    expect(libraryOf(event('email', 'a@example.invalid'))).toBeUndefined()
    expect(libraryOf(event('telegram', '42'))!.skillsDir).not.toBe(libraryOf(event('telegram', '43'))!.skillsDir)
  })
})

describe('a chat session with LOOPCLAW_SKILL_LIBRARY=on (OC-140)', () => {
  it('holds skill_library and its library folder as a skill root in a direct message, neither in a group', async () => {
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: { LOOPCLAW_WORKSPACE: workspace(), LOOPCLAW_STATE_DIR: workspace(), LOOPCLAW_MODEL: 'anthropic/x', LOOPZERO_API_KEY: 'k', LOOPCLAW_SKILL_LIBRARY: 'on' },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })
    const direct = await chat.sessions.lease(event('telegram', '42'))
    const group = await chat.sessions.lease(event('telegram', '42', 'group'))
    expect(toolNames(seen[0])).toContain('skill_library')
    expect(toolNames(seen[1])).not.toContain('skill_library')
    const roots = (options: AgentOptions | undefined): string[] => (options?.skills as { bundledDirs?: string[] } | undefined)?.bundledDirs ?? []
    expect(roots(seen[0]).some((dir) => dir.includes(join('skill-libraries', Buffer.from('telegram:42').toString('base64url'))))).toBe(true)
    expect(roots(seen[1]).some((dir) => dir.includes('skill-libraries'))).toBe(false)
    direct.release()
    group.release()
  })
})

describe('creativeSkillDirs (OC-143)', () => {
  it('offers the framework creative skills folder only when on', () => {
    expect(creativeSkillDirs({})).toEqual([])
    const [dir] = creativeSkillDirs({ LOOPCLAW_CREATIVE_SKILLS: 'on' })
    expect(dir).toMatch(/skills$/)
  })

  it('refuses a value other than on or off', () => {
    expect(() => creativeSkillDirs({ LOOPCLAW_CREATIVE_SKILLS: 'yes' })).toThrow(LoopClawConfigError)
  })
})

describe('autoReviewTools (OC-125)', () => {
  const review = (): Promise<string> => Promise.reject(new Error('not used'))
  const sandbox = new LocalSandbox()

  it('is off when LOOPCLAW_AUTOREVIEW is unset', () => {
    expect(autoReviewTools({}, { gitRepository: true, sandboxEnforced: true, sandbox }, review)).toEqual([])
  })

  it('refuses the start without a git workspace or an enforced sandbox', () => {
    const env = { LOOPCLAW_AUTOREVIEW: 'on' }
    expect(() => autoReviewTools(env, { gitRepository: false, sandboxEnforced: true, sandbox }, review)).toThrow(/git repository/)
    expect(() => autoReviewTools(env, { gitRepository: true, sandboxEnforced: false, sandbox }, review)).toThrow(/enforced sandbox/)
  })

  it('gives autoreview when on with a git workspace and an enforced sandbox', () => {
    expect(autoReviewTools({ LOOPCLAW_AUTOREVIEW: 'on' }, { gitRepository: true, sandboxEnforced: true, sandbox }, review).map((tool) => tool.name)).toEqual(['autoreview'])
  })
})
