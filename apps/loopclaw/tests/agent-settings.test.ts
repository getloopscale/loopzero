import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readAgentSettings } from '../src/routing/agent-settings.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'

function dir(persona: string): string {
  const d = mkdtempSync(join(tmpdir(), 'loopclaw-agent-settings-'))
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'SOUL.md'), persona)
  return d
}

function event(sender: string, channel: { id: string; type: string } = { id: 'dm1', type: 'dm' }): MessageEvent {
  return { id: 'm', platform: 'matrix', sender: { id: sender }, channel, text: 'hi', receivedAt: 0, matrix: { raw: null } } as unknown as MessageEvent
}

describe('per-agent settings (OC-81)', () => {
  const base = { LOOPCLAW_MODEL: 'openrouter/google/gemini-2.5-flash-lite', OPENROUTER_API_KEY: 'k', LOOPCLAW_AGENTS: 'work=/w/work' }

  it('reads each agent its own model and tool profile', () => {
    const settings = readAgentSettings({ ...base, LOOPCLAW_AGENT_MODELS: 'work=openrouter/anthropic/claude-sonnet-4.5', LOOPCLAW_AGENT_TOOL_PROFILES: 'work=Messaging,main=minimal' })
    expect(settings.get('work')).toEqual({ model: 'openrouter/anthropic/claude-sonnet-4.5', toolProfile: 'messaging' })
    expect(settings.get('main')).toEqual({ toolProfile: 'minimal' })
  })

  it('refuses an agent the instance does not know', () => {
    expect(() => readAgentSettings({ ...base, LOOPCLAW_AGENT_MODELS: 'ghost=openrouter/x' })).toThrow(/ghost, which is neither main/)
  })

  it('refuses a profile that does not exist', () => {
    expect(() => readAgentSettings({ ...base, LOOPCLAW_AGENT_TOOL_PROFILES: 'work=root' })).toThrow(LoopClawConfigError)
  })

  it('refuses a model whose provider key is missing, as the start does for LOOPCLAW_MODEL', () => {
    const env = { LOOPCLAW_MODEL: 'anthropic/claude-x', ANTHROPIC_API_KEY: 'sk-ant-api03-test', LOOPCLAW_AGENTS: 'work=/w/work' }
    expect(readAgentSettings({ ...env, LOOPCLAW_AGENT_MODELS: 'work=anthropic/claude-y' }).get('work')?.model).toBe('anthropic/claude-y')
    expect(() => readAgentSettings({ ...env, LOOPCLAW_AGENT_MODELS: 'work=openai/gpt-x' })).toThrow(LoopClawConfigError)
  })

  it('opens a routed agent on its own model and the main agent on LOOPCLAW_MODEL', async () => {
    const main = dir('MAIN')
    const work = dir('WORK')
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: { ...base, LOOPCLAW_WORKSPACE: main, LOOPCLAW_AGENTS: `work=${work}`, LOOPCLAW_ROUTES: 'matrix:@peer=work', LOOPCLAW_AGENT_MODELS: 'work=openrouter/anthropic/claude-sonnet-4.5' },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })
    const peer = await chat.sessions.lease(event('@peer'))
    const owner = await chat.sessions.lease(event('@owner'))
    expect(JSON.stringify(seen[0]?.model)).toContain('claude-sonnet-4.5')
    expect(JSON.stringify(seen[1]?.model)).toContain('gemini-2.5-flash-lite')
    peer.release()
    owner.release()
  })

  it('answers a group with the agent of its channel route and the agent workspace', async () => {
    const main = dir('MAIN')
    const work = dir('WORK')
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: { ...base, LOOPCLAW_WORKSPACE: main, LOOPCLAW_AGENTS: `work=${work}`, LOOPCLAW_ROUTES: 'matrix#!room=work' },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })
    const inRoom = await chat.sessions.lease(event('@anyone', { id: '!room', type: 'group' }))
    const elsewhere = await chat.sessions.lease(event('@anyone', { id: '!other', type: 'group' }))
    expect(seen[0]?.local?.cwd).toBe(work)
    expect(seen[1]?.local?.cwd).toBe(main)
    inRoom.release()
    elsewhere.release()
  })
})
