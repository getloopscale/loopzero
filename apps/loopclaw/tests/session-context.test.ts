/** What `/export` and `/export-trajectory` read of a session: the system prompt and tools its agent opened with. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-session-context-')))
  roots.push(dir)
  writeFileSync(join(dir, 'SOUL.md'), 'TIDE-PERSONA')
  return dir
}

const event = (sender: string): MessageEvent =>
  ({ id: 'm', platform: 'matrix', sender: { id: sender }, channel: { id: 'dm1', type: 'dm' }, text: 'hi', receivedAt: 0, matrix: { raw: null } }) as unknown as MessageEvent

describe('the context of a chat session', () => {
  it('is the system prompt and the tools its agent was opened with', async () => {
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: { LOOPCLAW_WORKSPACE: workspace(), LOOPCLAW_MODEL: 'anthropic/x', LOOPZERO_API_KEY: 'k' },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })

    const lease = await chat.sessions.lease(event('@peer'))
    const context = chat.contextOf(event('@peer'))
    lease.release()

    expect(context?.systemPrompt).toBe(seen[0]?.systemPrompt)
    expect(context?.systemPrompt).toContain('TIDE-PERSONA')
    expect(context?.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining((seen[0]?.tools ?? []).map((tool) => tool.name)))
  })

  it('is not known for a session whose agent has not opened', () => {
    const chat = chatSessions({
      env: { LOOPCLAW_WORKSPACE: workspace(), LOOPCLAW_MODEL: 'anthropic/x', LOOPZERO_API_KEY: 'k' },
      getOrCreate: async () => ({ dispose: async () => undefined }) as never,
      write: () => undefined,
    })

    expect(chat.contextOf(event('@peer'))).toBeUndefined()
  })
})
