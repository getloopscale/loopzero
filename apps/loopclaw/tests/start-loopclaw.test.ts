import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

import { createAppHost } from 'loopzero-host/app-host'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../src/composition.js'
import type { RunningLoopClaw } from '../src/composition.js'
import { LoopClawBindError, LoopClawConfigError } from '../src/control-plane/errors.js'
import { listenControlPlane } from '../src/control-plane/listener.js'
import type { DatabasePool } from '../src/database-setting.js'
import { capturingStream, fakeBuilders, noAgent, signedLinePost, TELEGRAM_AND_LINE } from './composition-fixtures.js'
import { FakeAdapter, deferred, waitFor } from './fakes.js'
import { fakeScheduleDatabase } from './support/fake-schedule-database.js'

// Each start makes its tool root `files/` in its working directory (B-382): a scratch one, never the checkout.
const TOOL_CWD = mkdtempSync(join(tmpdir(), 'loopclaw-start-'))
afterAll(() => rmSync(TOOL_CWD, { recursive: true, force: true }))


/** A `listen` that binds only when the test says so, and counts the closes of what it bound. */
function heldListen(listening: Promise<void>) {
  const calls = { closes: 0 }
  const listen: typeof listenControlPlane = async (options) => {
    await listening
    const handle = await listenControlPlane(options)
    return {
      ...handle,
      close: () => {
        calls.closes += 1
        return handle.close()
      },
    }
  }
  return { listen, calls }
}

describe('startLoopClaw', () => {
  const running: RunningLoopClaw[] = []
  afterEach(async () => {
    for (const app of running.splice(0)) {
      await app.loop.stopAll()
      await app.close()
    }
  })

  it('starts serving and stops on SIGTERM', async () => {
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const exit = vi.fn()
    const capture = capturingStream()
    const app = await startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals, exit, streams: [capture] })
    running.push(app)
    await app.loop.ready
    const base = `http://127.0.0.1:${app.address().port}`

    expect((await fetch(signedLinePost(base))).status).toBe(200)
    signals.emit('SIGTERM')
    await waitFor(() => exit.mock.calls.length === 1, 2000, 'exit after SIGTERM')

    expect(exit).toHaveBeenCalledWith(0)
    expect([...adapters.values()].map((adapter) => adapter.disconnects)).toEqual([1, 1])
    await expect(fetch(`${base}/webhooks/line`, { method: 'POST' })).rejects.toThrow()
  })

  it('a signal during server initialization stops runners and closes the server', async () => {
    const listening = deferred<void>()
    const { listen, calls } = heldListen(listening.promise)
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const exit = vi.fn()
    const starting = startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals, exit, listen, streams: [capturingStream()] })
    await waitFor(() => adapters.size === 2 && [...adapters.values()].every((a) => a.connects === 1), 1000, 'both runners to connect')
    await new Promise((resolve) => setImmediate(resolve))

    signals.emit('SIGTERM')
    await waitFor(() => [...adapters.values()].every((adapter) => adapter.disconnects === 1), 1000, 'the runners to stop')
    expect(calls.closes).toBe(0)

    listening.resolve()
    running.push(await starting)
    await waitFor(() => exit.mock.calls.length === 1, 1000, 'exit after the server closed')
    expect(calls.closes).toBe(1)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('a signal while a connect is pending exits without waiting for it', async () => {
    const { builders } = fakeBuilders({ telegram: new FakeAdapter('telegram', { connect: () => new Promise<boolean>(() => {}) }) })
    const signals = new EventEmitter()
    const exit = vi.fn()
    const app = await startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals, exit, streams: [capturingStream()], startTimeoutMs: 5000 })

    signals.emit('SIGTERM')

    await waitFor(() => exit.mock.calls.length === 1, 1000, 'exit while telegram is still connecting')
    expect(exit).toHaveBeenCalledWith(0)
    expect(app.loop.started.has('telegram')).toBe(false)
  })

  it('shutdown flushes the output mask', async () => {
    const { builders } = fakeBuilders()
    const signals = new EventEmitter()
    const capture = capturingStream()
    let atExit = ''
    const exit = vi.fn(() => {
      atExit = capture.text()
    })
    const app = await startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals, exit, streams: [capture] })
    running.push(app)

    capture.write('token telegram-token-value\n')
    capture.write('last words telegram-tok')
    signals.emit('SIGTERM')
    await waitFor(() => exit.mock.calls.length === 1, 2000, 'exit after SIGTERM')

    expect(atExit).toContain('token [redacted]\n')
    expect(atExit).toContain('last words telegram-tok')
    expect(atExit).not.toContain('telegram-token-value')
  })

  it('a listen that fails stops the runners and rejects', async () => {
    const occupied = await listenControlPlane({ handler: async () => new Response(null), port: 0, host: '127.0.0.1', stderr: () => undefined })
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const env = { ...TELEGRAM_AND_LINE, LOOPCLAW_PORT: String(occupied.address().port) }

    const starting = startLoopClaw({ cwd: TOOL_CWD, env, agentFactory: noAgent, builders, signals, exit: vi.fn(), streams: [capturingStream()] })

    await expect(starting).rejects.toThrow(LoopClawBindError)
    await waitFor(
      () => [...adapters.values()].every((adapter) => adapter.disconnects === adapter.connects),
      1000,
      'every connected runner to be stopped',
    )
    expect(signals.listenerCount('SIGTERM')).toBe(0)
    await occupied.close()
  })

  it('a listen that fails stops each runner once, and closing again stops nothing more', async () => {
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const listen: typeof listenControlPlane = () => Promise.reject(new LoopClawBindError('refused to bind'))

    await expect(startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals, exit: vi.fn(), listen, streams: [capturingStream()] })).rejects.toThrow(LoopClawBindError)

    await waitFor(() => adapters.size === 2 && [...adapters.values()].every((adapter) => adapter.disconnects === 1), 1000, 'each runner to be stopped')
    await new Promise((resolve) => setImmediate(resolve))
    expect([...adapters.values()].map((adapter) => adapter.disconnects)).toEqual([1, 1])
    expect(signals.listenerCount('SIGTERM')).toBe(0)
    expect(signals.listenerCount('exit')).toBe(0)
  })

  it('a listen that fails stops the services once each, the last started first', async () => {
    const order: string[] = []
    const { adapters, builders } = fakeBuilders()
    const disconnect = vi.spyOn(FakeAdapter.prototype, 'disconnect').mockImplementation(async () => void order.push('channel loop'))
    const { pool } = fakeScheduleDatabase({ onEnd: () => void order.push('database') })
    const listen: typeof listenControlPlane = () => Promise.reject(new LoopClawBindError('refused to bind'))
    try {
      const env = { ...TELEGRAM_AND_LINE, LOOPCLAW_DATABASE: 'postgres://claw:pw@db.example:5432/claw' } // trufflehog:ignore -- fake DSN
      await expect(
        startLoopClaw({ cwd: TOOL_CWD, env, agentFactory: noAgent, builders, signals: new EventEmitter(), exit: vi.fn(), listen, streams: [capturingStream()], database: { openPool: () => pool } }),
      ).rejects.toThrow(LoopClawBindError)
      await new Promise((resolve) => setImmediate(resolve))
      expect(adapters.size).toBe(2)
      // The database pool is registered before the app: every runner stops once, then the pool ends, once.
      expect(order.at(-1)).toBe('database')
      expect(order.filter((step) => step === 'database')).toHaveLength(1)
      expect(order.length).toBeGreaterThan(1)
      expect(order.slice(0, -1).every((step) => step === 'channel loop')).toBe(true)
    } finally {
      disconnect.mockRestore()
    }
  })

  it('a service registered between two others is stopped between them, with no stop list to edit', async () => {
    const order: string[] = []
    const inserted = createAppHost()
    for (const name of ['app', 'acp sessions', 'fake', 'scheduler']) inserted.service(name, () => undefined, () => void order.push(name))
    await inserted.start()
    await inserted.close()
    expect(order).toEqual(['scheduler', 'fake', 'acp sessions', 'app'])
  })

  it('a signal while the database opens waits for the start, then stops the runners', async () => {
    const release = deferred<void>()
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const exit = vi.fn()
    let connecting = false
    const pool: DatabasePool = {
      query: async () => (await release.promise, { rows: [] }),
      connect: async () => {
        connecting = true
        await release.promise
        return { query: () => Promise.resolve({ rows: [] }), release: () => undefined }
      },
      end: () => Promise.resolve(),
    }
    const env = { ...TELEGRAM_AND_LINE, LOOPCLAW_DATABASE: 'postgres://claw:pw@db.example:5432/claw' } // trufflehog:ignore -- fake DSN
    const starting = startLoopClaw({ cwd: TOOL_CWD, env, agentFactory: noAgent, builders, signals, exit, streams: [capturingStream()], database: { openPool: () => pool } })
    const outcome = starting.then(() => undefined, (error: unknown) => error)
    // The database opens before the app, so a database that is down refuses the start before any runner connects.
    await waitFor(() => connecting, 1000, 'the database to start opening')
    expect(adapters.size).toBe(0)

    signals.emit('SIGTERM')
    release.resolve()

    const app = await starting
    expect(app.close).toBeTypeOf('function')
    expect(await outcome).toBeUndefined()
    await waitFor(() => exit.mock.calls.length === 1, 1000, 'exit after the shutdown')
    expect(exit).toHaveBeenCalledWith(0)
    expect([...adapters.values()].map((adapter) => adapter.disconnects)).toEqual([1, 1])
  })

  it('masks the LOOPZERO_API_KEY model key', async () => {
    const { builders } = fakeBuilders()
    const capture = capturingStream()
    const app = await startLoopClaw({ cwd: TOOL_CWD,
      env: { ...TELEGRAM_AND_LINE, LOOPZERO_API_KEY: 'loopzero-api-key-value' },
      agentFactory: noAgent,
      builders,
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [capture],
    })
    running.push(app)

    capture.write('failed with loopzero-api-key-value\n')

    expect(capture.text()).toContain('failed with [redacted]\n')
    expect(capture.text()).not.toContain('loopzero-api-key-value')
  })

  it('masks the OpenRouter model key and the control token', async () => {
    const { builders } = fakeBuilders()
    const capture = capturingStream()
    const token = 'control-token-value-0123456789abcdef'
    const app = await startLoopClaw({ cwd: TOOL_CWD,
      env: { ...TELEGRAM_AND_LINE, LOOPCLAW_CONTROL_TOKEN: token },
      agentFactory: noAgent,
      builders,
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [capture],
    })
    running.push(app)

    capture.write(`key openrouter-key-value token ${token}\n`)

    expect(capture.text()).toContain('key [redacted] token [redacted]\n')
    expect(capture.text()).not.toContain('openrouter-key-value')
    expect(capture.text()).not.toContain(token)
  })

  it('serves /health and the webhook routes on the one listener', async () => {
    const { builders } = fakeBuilders()
    const capture = capturingStream()
    const app = await startLoopClaw({ cwd: TOOL_CWD, env: TELEGRAM_AND_LINE, agentFactory: noAgent, builders, signals: new EventEmitter(), exit: vi.fn(), streams: [capture] })
    running.push(app)
    await app.loop.ready
    const base = `http://127.0.0.1:${app.address().port}`

    const health = await fetch(`${base}/health`)

    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })
    expect((await fetch(signedLinePost(base))).status).toBe(200)
    expect((await fetch(`${base}/webhooks/sms`, { method: 'POST' })).status).toBe(404)
    expect(capture.text()).toContain(`loopclaw: control plane listening on 127.0.0.1:${app.address().port}`)
  })

  it('an unreadable pairing file stops the start before anything is written or installed', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'loopclaw-start-state-'))
    writeFileSync(join(stateDir, 'pairing.json'), 'not json')
    const { adapters, builders } = fakeBuilders()
    const signals = new EventEmitter()
    const capture = capturingStream()
    const write = capture.write
    const env = { ...TELEGRAM_AND_LINE, LOOPCLAW_DM_POLICY: 'pairing', LOOPCLAW_STATE_DIR: stateDir }
    try {
      const starting = startLoopClaw({ cwd: TOOL_CWD, env, agentFactory: noAgent, builders, signals, exit: vi.fn(), streams: [capture] })

      await expect(starting).rejects.toThrow(LoopClawConfigError)
      expect(capture.text()).toBe('')
      expect(capture.write).toBe(write)
      expect(signals.listenerCount('SIGTERM')).toBe(0)
      expect(signals.listenerCount('exit')).toBe(0)
      expect(adapters.size).toBe(0)
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })

  it('refuses to start without a model', async () => {
    const { adapters, builders } = fakeBuilders()
    const { LOOPCLAW_MODEL: _omitted, ...env } = TELEGRAM_AND_LINE

    const starting = startLoopClaw({ cwd: TOOL_CWD, env, agentFactory: noAgent, builders, signals: new EventEmitter(), exit: vi.fn(), streams: [capturingStream()] })

    await expect(starting).rejects.toBeInstanceOf(LoopClawConfigError)
    await expect(starting).rejects.toThrow(/LOOPCLAW_MODEL/)
    expect(adapters.size).toBe(0)
  })
})
