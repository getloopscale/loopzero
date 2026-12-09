import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'

/**
 * A model key reloaded from the configuration file reaches the chats already open
 * (getloopscale/loopzero#49). On 2026-12-09 a key changed in the file applied to new conversations
 * only: an open one kept answering with the agent built on the old key until LoopClaw restarted.
 */

const EVENT = { platform: 'webchat', sender: { id: 'owner' }, channel: { type: 'dm', id: 'chat-1' } } as unknown as MessageEvent

let workspace: string | undefined

afterEach(() => {
  if (workspace !== undefined) rmSync(workspace, { recursive: true, force: true })
  workspace = undefined
})

function openSessions(env: Record<string, string | undefined>) {
  const keys: unknown[] = []
  const { sessions, withAgent } = chatSessions({
    env,
    write: () => undefined,
    getOrCreate: async (_id, options) => {
      keys.push(options.apiKey)
      return { send: () => Promise.reject(new Error('no turn')), dispose: async () => undefined } as never
    },
  })
  const openTurn = () => withAgent(EVENT, (lease) => lease.release())
  return { sessions, openTurn, keys }
}

describe('a model key reloaded while a chat is open', () => {
  it('reaches the open chat on its next turn', async () => {
    workspace = mkdtempSync(join(tmpdir(), 'loopclaw-hot-key-'))
    const env = { LOOPCLAW_MODEL: 'openrouter/m', OPENROUTER_API_KEY: 'old-key', LOOPCLAW_WORKSPACE: workspace }
    const { sessions, openTurn, keys } = openSessions(env)
    await openTurn()

    env.OPENROUTER_API_KEY = 'new-key'
    sessions.modelSettingsChanged()
    await openTurn()

    expect(keys).toEqual(['old-key', 'new-key'])
    await sessions.disposeAll()
  })

  it('keeps the open agent while nothing changed', async () => {
    workspace = mkdtempSync(join(tmpdir(), 'loopclaw-hot-key-'))
    const env = { LOOPCLAW_MODEL: 'openrouter/m', OPENROUTER_API_KEY: 'old-key', LOOPCLAW_WORKSPACE: workspace }
    const { sessions, openTurn, keys } = openSessions(env)

    await openTurn()
    await openTurn()

    expect(keys).toEqual(['old-key'])
    await sessions.disposeAll()
  })
})
