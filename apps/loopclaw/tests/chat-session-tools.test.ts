/** A chat session's agent holds every tool it was given: the profile's, `skill_read` and the session tools, together. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'
import { dm } from './memory-sdk-support.js'
import { advertisedTools, startModelStub } from './model-stub.js'

afterEach(() => vi.unstubAllEnvs())

const dir = (): string => mkdtempSync(join(tmpdir(), 'loopclaw-chat-session-tools-'))
const probe = (name: string): CustomTool => ({
  name,
  description: `The ${name} probe.`,
  inputSchema: { type: 'object', properties: {} },
  handler: () => Promise.resolve('ok'),
})

describe('the tools of a chat session', () => {
  it('keeps the tool profile beside skill_read and the session tools of an owner\'s direct chat', async () => {
    const stub = await startModelStub([{ text: 'ok' }])
    vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
    vi.stubEnv('HOME', dir())
    const { sessions, withAgent } = chatSessions({
      env: {
        LOOPCLAW_MODEL: 'openai/stub',
        OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
        LOOPCLAW_WORKSPACE: dir(),
        LOOPCLAW_STATE_DIR: dir(),
        LOOPCLAW_OWNERS: 'telegram:281',
        LOOPCLAW_SKILL_WORKSHOP: 'off',
      },
      toolsFor: () => ({ tools: [probe('profile_probe')], plugins: [] }),
      sessionTools: () => [probe('session_probe')],
      write: () => undefined,
    })
    try {
      await withAgent(dm('telegram', '281'), async (lease) => {
        const run = await lease.agent.send('hello')
        await run.wait()
        lease.release()
      })
      expect(advertisedTools(stub.requests[0])).toEqual(expect.arrayContaining(['profile_probe', 'session_probe', 'skill_read']))
    } finally {
      await sessions.disposeAll()
      await stub.close()
    }
  })
})
