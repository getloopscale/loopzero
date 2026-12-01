import { Agent } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createSessionModelSwitch } from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const OWN = {
  id: 'openrouter/big-model',
  url: 'http://models.invalid/v1',
  params: [{ id: 'thinking', value: 'high' }],
}

describe('createSessionModelSwitch', () => {
  it('gives the second model, with the agent own url and params, to a session that turned it on', () => {
    const fast = createSessionModelSwitch(' openrouter/fast-model ')
    fast.turnOn('chat-a')

    const model = fast.modelFor('chat-a', { model: OWN })

    expect(fast.model).toBe('openrouter/fast-model')
    expect(model).toEqual({ id: 'openrouter/fast-model', url: OWN.url, params: OWN.params })
  })

  it('names no model for a session that never turned it on', () => {
    const fast = createSessionModelSwitch('openrouter/fast-model')

    expect(fast.modelFor('chat-b', { model: OWN })).toBeUndefined()
  })

  it('hands back the agent own selection once turned off while the agent still runs on the second model', () => {
    const fast = createSessionModelSwitch('openrouter/fast-model')
    const agent: { model: typeof OWN | { id: string } } = { model: OWN }
    fast.turnOn('chat-a')
    agent.model = fast.modelFor('chat-a', agent)!

    fast.turnOff('chat-a')

    expect(fast.isOn('chat-a')).toBe(false)
    expect(fast.modelFor('chat-a', agent)).toEqual(OWN)
  })

  it('names no model once the agent is back on its own one', () => {
    const fast = createSessionModelSwitch('openrouter/fast-model')
    const agent = { model: OWN }
    fast.turnOn('chat-a')
    fast.modelFor('chat-a', agent)
    fast.turnOff('chat-a')

    expect(fast.modelFor('chat-a', agent)).toBeUndefined()
  })

  it('refuses a blank model', () => {
    expect(() => createSessionModelSwitch(' ')).toThrow(TypeError)
  })
})

describe('createSessionModelSwitch with a real SDK agent', () => {
  it('runs the agent on its own model again after the switch is turned off', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-model-switch-'))
    roots.push(root)
    const server = await startScriptedModelServer({
      steps: [{ text: 'one' }, { text: 'two' }, { text: 'three' }],
    })
    const own = { ...server.model, id: 'lmstudio/own-model' }
    const agent = await Agent.create({
      agentId: `switch-${String(Date.now())}`,
      apiKey: 'local',
      model: own,
      local: { cwd: root, sessionDir: join(root, 'sessions') },
    })
    const fast = createSessionModelSwitch('lmstudio/fast-model')
    const send = async (text: string) => {
      const model = fast.modelFor('chat', agent)
      await (await agent.send(text, model === undefined ? {} : { model })).wait()
    }
    try {
      fast.turnOn('chat')
      await send('first')
      const whileOn = agent.model?.id
      fast.turnOff('chat')
      await send('second')
      await send('third')

      expect(whileOn).toBe('lmstudio/fast-model')
      expect(agent.model?.id).toBe('lmstudio/own-model')
      expect(server.requests.map((request) => request.model)).toEqual([
        'fast-model',
        'own-model',
        'own-model',
      ])
    } finally {
      await agent.dispose()
      await server.close()
    }
  })
})
