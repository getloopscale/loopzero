import { Agent } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createSessionModelSwitch } from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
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

  it('asks for a service tier on the agent own model when the switch names a tier and no model', () => {
    const fast = createSessionModelSwitch({ serviceTier: 'priority' })
    fast.turnOn('chat-a')

    expect(fast.model).toBeUndefined()
    expect(fast.serviceTier).toBe('priority')
    expect(fast.modelFor('chat-a', { model: OWN })).toEqual({ ...OWN, serviceTier: 'priority' })
  })

  it('carries both the second model and the tier when the switch names both', () => {
    const fast = createSessionModelSwitch({
      model: 'openrouter/fast-model',
      serviceTier: 'priority',
    })
    fast.turnOn('chat-a')

    expect(fast.modelFor('chat-a', { model: OWN })).toEqual({
      id: 'openrouter/fast-model',
      url: OWN.url,
      params: OWN.params,
      serviceTier: 'priority',
    })
  })

  it('hands back the agent own selection, without the tier, once a tier switch is turned off', () => {
    const fast = createSessionModelSwitch({ serviceTier: 'priority' })
    const agent: { model: typeof OWN | { id: string } } = { model: OWN }
    fast.turnOn('chat-a')
    agent.model = fast.modelFor('chat-a', agent)!

    fast.turnOff('chat-a')
    const back = fast.modelFor('chat-a', agent)
    agent.model = back!

    expect(back).toEqual(OWN)
    expect(fast.modelFor('chat-a', agent)).toBeUndefined()
  })

  it('refuses a switch that names neither a model nor a tier', () => {
    expect(() => createSessionModelSwitch({})).toThrow(TypeError)
    expect(() => createSessionModelSwitch({ model: ' ' })).toThrow(TypeError)
  })
})

describe('createSessionModelSwitch with a real SDK agent', () => {
  it('runs the agent with the tier while a tier switch is on, and on its own selection once it is off', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-tier-switch-'))
    roots.push(root)
    const server = await startScriptedModelServer({
      steps: [{ text: 'one' }, { text: 'two' }, { text: 'three' }],
    })
    // The selection is what the switch owns; how each provider puts the tier on the wire is the
    // SDK's, checked there and live against OpenRouter.
    const own = { ...server.model, id: 'openrouter/vendor/own-model' }
    // The SDK builds its OpenRouter client only when OPENROUTER_API_KEY is set, whatever `apiKey`
    // says, so without it every turn ends in `provider_unresolved` before any request. The url above
    // sends the requests to the scripted server, so a placeholder is enough, and a real key in the
    // developer's shell is never sent anywhere.
    vi.stubEnv('OPENROUTER_API_KEY', 'local')
    const agent = await Agent.create({
      agentId: `tier-switch-${String(Date.now())}`,
      apiKey: 'local',
      model: own,
      local: { cwd: root, sessionDir: join(root, 'sessions') },
    })
    const fast = createSessionModelSwitch({ serviceTier: 'priority' })
    const send = async (text: string) => {
      const model = fast.modelFor('chat', agent)
      await (await agent.send(text, model === undefined ? {} : { model })).wait()
    }
    try {
      fast.turnOn('chat')
      await send('first')
      const whileOn = agent.model
      fast.turnOff('chat')
      await send('second')
      await send('third')

      expect(whileOn).toEqual({ ...own, serviceTier: 'priority' })
      expect(agent.model).toEqual(own)
      expect(server.requests).toHaveLength(3)
    } finally {
      await agent.dispose()
      await server.close()
    }
  })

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
