import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startLoopBot } from '../src/composition.js'
import type { RunningLoopBot } from '../src/composition.js'
import { resolveInstance } from '../src/instance.js'
import { capturingStream, fakeBuilders, noAgent } from './composition-fixtures.js'

const ENV = {
  LOOPBOT_OWNERS: 'telegram:owner',
  LOOPBOT_DM_POLICY: 'allowlist',
  LOOPBOT_PORT: '0',
  LOOPBOT_MODEL: 'test-model',
  OPENROUTER_API_KEY: 'openrouter-key-value',
  LOOPBOT_MDNS: 'off',
}

/** FR-007 (B-514): the start names the instance in its first stderr line and on its handle. */
describe('the instance start line', () => {
  const running: RunningLoopBot[] = []
  afterEach(async () => {
    for (const app of running.splice(0)) {
      await app.loop.stopAll()
      await app.close()
    }
  })

  async function start(instance?: ReturnType<typeof resolveInstance>) {
    const stdout = capturingStream()
    const stderr = capturingStream()
    const app = await startLoopBot({
      env: ENV,
      agentFactory: noAgent,
      builders: fakeBuilders().builders,
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [stdout, stderr],
      ...(instance === undefined ? {} : { instance }),
    })
    running.push(app)
    return { app, firstLine: stderr.text().split('\n')[0] }
  }

  it('the first start line names the instance and the handle carries it', async () => {
    const name = 'abcdefghij-12345'
    const instance = resolveInstance({ LOOPBOT_PROFILE: name }, { homeDir: '/h' })
    const profiled = await start(instance)
    expect(profiled.firstLine).toBe(`loopbot-${name}: instance started, profile directory /h/.loopzero/profiles/${name}`)
    expect(profiled.app.instance.label).toBe(`loopbot-${name}`)

    const plain = await start()
    expect(plain.firstLine).toBe('loopbot: instance started, no profile')
    expect(plain.app.instance).toEqual({ label: 'loopbot', overrides: {} })
  })
})
