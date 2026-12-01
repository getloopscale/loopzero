import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'

function workspaceWithSkills(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-routed-skills-')))
  mkdirSync(join(dir, 'skills'))
  return dir
}

function directMessage(sender: string): MessageEvent {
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

describe('the skills of a routed chat agent', () => {
  it('come from the routed agent workspace, not the main one', async () => {
    const main = workspaceWithSkills()
    const work = workspaceWithSkills()
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: {
        LOOPCLAW_WORKSPACE: main,
        LOOPCLAW_MODEL: 'anthropic/x',
        LOOPZERO_API_KEY: 'k',
        LOOPCLAW_AGENTS: `work=${work}`,
        LOOPCLAW_ROUTES: 'matrix:@peer=work',
      },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })

    const lease = await chat.sessions.lease(directMessage('@peer'))
    const roots = JSON.stringify(seen[0]?.skills)
    lease.release()

    expect(roots).toContain(JSON.stringify(join(work, 'skills')).slice(1, -1))
    expect(roots).not.toContain(JSON.stringify(join(main, 'skills')).slice(1, -1))
  })
})
