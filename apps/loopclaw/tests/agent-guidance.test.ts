import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { readAgentGuidance } from '../src/agent/agent-guidance.js'
import { createAgentFactory } from '../src/control-plane/agent-factory.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import type { LoopClawAgentOptions } from '../src/agent/create-agent.js'
import type { TurnAgent } from '../src/control-plane/turn.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'

function directory(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-guidance-')))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

function event(sender: string): MessageEvent {
  return {
    id: 'm',
    platform: 'matrix',
    sender: { id: sender },
    channel: { id: 'dm1', type: 'dm' },
    text: 'hi',
    receivedAt: 0,
    matrix: { raw: null },
  } as unknown as MessageEvent
}

describe('readAgentGuidance (OC-124)', () => {
  it('is off when LOOPCLAW_AGENT_GUIDANCE_DIR is unset', () => {
    expect(readAgentGuidance({ LOOPCLAW_AGENT_GUIDANCE_AGENTS: 'main' })).toBeUndefined()
  })

  it('refuses the start with a config error naming the variable when a file cannot be loaded', () => {
    const dir = directory({})
    const read = (): unknown =>
      readAgentGuidance({
        LOOPCLAW_AGENT_GUIDANCE_DIR: dir,
        LOOPCLAW_AGENT_GUIDANCE_AGENTS: 'main',
        LOOPCLAW_AGENT_GUIDANCE_APPEND: 'missing.md',
      })
    expect(read).toThrow(LoopClawConfigError)
    expect(read).toThrow(/LOOPCLAW_AGENT_GUIDANCE_\*: agent guidance: instruction file 1 could not be loaded/)
  })
})

describe('shared guidance on the agents LoopClaw builds (OC-124)', () => {
  it('appends the shared file to the /control agent prompt after its persona', async () => {
    const guidanceDir = directory({ 'shared.md': 'SHARED-GUIDANCE' })
    const workspace = directory({ 'SOUL.md': 'OWN-PERSONA' })
    const prompts: string[] = []
    const create = async (options: LoopClawAgentOptions): Promise<TurnAgent> => {
      prompts.push(options.systemPrompt)
      return {} as TurnAgent
    }
    await createAgentFactory(
      {
        LOOPCLAW_MODEL: 'm',
        OPENROUTER_API_KEY: 'k',
        LOOPCLAW_WORKSPACE: workspace,
        LOOPCLAW_AGENT_GUIDANCE_DIR: guidanceDir,
        LOOPCLAW_AGENT_GUIDANCE_AGENTS: 'main',
        LOOPCLAW_AGENT_GUIDANCE_APPEND: 'shared.md',
      },
      create,
    )()
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatch(/OWN-PERSONA[\s\S]*SHARED-GUIDANCE$/)
  })

  it('gives a routed chat agent the guidance only when its id is listed', async () => {
    const guidanceDir = directory({ 'first.md': 'PREPENDED-GUIDANCE' })
    const main = directory({ 'SOUL.md': 'MAIN-PERSONA' })
    const work = directory({ 'SOUL.md': 'WORK-PERSONA' })
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: {
        LOOPCLAW_WORKSPACE: main,
        LOOPCLAW_MODEL: 'anthropic/x',
        LOOPZERO_API_KEY: 'k',
        LOOPCLAW_AGENTS: `work=${work}`,
        LOOPCLAW_ROUTES: 'matrix:@peer=work',
        LOOPCLAW_AGENT_GUIDANCE_DIR: guidanceDir,
        LOOPCLAW_AGENT_GUIDANCE_AGENTS: 'work',
        LOOPCLAW_AGENT_GUIDANCE_PREPEND: 'first.md',
      },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })
    const peer = await chat.sessions.lease(event('@peer'))
    const owner = await chat.sessions.lease(event('@owner'))
    expect(String(seen[0]?.systemPrompt)).toMatch(/^PREPENDED-GUIDANCE[\s\S]*WORK-PERSONA/)
    expect(String(seen[1]?.systemPrompt)).toContain('MAIN-PERSONA')
    expect(String(seen[1]?.systemPrompt)).not.toContain('PREPENDED-GUIDANCE')
    peer.release()
    owner.release()
  })
})
