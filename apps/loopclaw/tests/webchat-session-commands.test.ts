import { describe, expect, it, vi } from 'vitest'

import { createTurnControl } from 'loopzero-agents/commands'

import { THINKING_LEVELS, type ThinkingLevel } from '../src/agent/create-agent.js'
import type { TurnEvent, TurnRunner } from '../src/control-plane/turn.js'
import { NEW_CONVERSATION_REPLY } from '../src/webchat/local-commands.js'
import { webchatTurnFor } from '../src/webchat/session-commands.js'

function collect() {
  const events: TurnEvent[] = []
  const emit = (event: TurnEvent): void => void events.push(event)
  const text = (): string => events.map((e) => (e.type === 'text_delta' ? String(e.content) : '')).join('')
  return { emit, text, events }
}

function build(runner: TurnRunner, withReset = true) {
  const reset = vi.fn(async () => undefined)
  const sent: { note: string; queueMode: unknown }[] = []
  const think = vi.fn()
  // The sessions' control, as `chatSessions` builds it: a level set reaches the session (`think`).
  const control = createTurnControl<ThinkingLevel>({
    effortLevels: THINKING_LEVELS,
    onEffort: (key, level) => {
      if (level !== undefined) think(key, level)
    },
  })
  const compactRun = vi.fn(async () => ({ preTokens: 9, postTokens: 3 }))
  const turnFor = webchatTurnFor({
    model: 'm-1',
    runnerFor: () => runner,
    withChatAgent: async (_event, work) =>
      work({ agent: { send: async (note: string, o: { queueMode?: unknown }) => (sent.push({ note, queueMode: o.queueMode }), {}) }, agentId: 'a-1', release: () => undefined } as never),
    turns: { control, keyOf: (event) => event.channel.id },
    compact: { run: compactRun, write: () => undefined },
    ...(withReset ? { reset } : {}),
  })
  return { turnFor, sent, think, compactRun, reset }
}

describe('WebChat slash commands', () => {
  it('answers /think, /compact and /status without a model turn', async () => {
    const runner = vi.fn<TurnRunner>()
    const { turnFor, think, compactRun } = build(runner)
    const run = turnFor('c1')
    const a = collect()
    expect(await run('/think high', a.emit)).toEqual({ ok: true })
    expect(a.text()).toBe('Thinking level set to high.')
    expect(think).toHaveBeenCalledWith(expect.anything(), 'high')
    const b = collect()
    await run('/think extreme', b.emit)
    expect(b.text()).toContain('Usage: /think')
    const c = collect()
    await run('/compact', c.emit)
    expect(c.text()).toContain('9 → 3')
    expect(compactRun).toHaveBeenCalledWith('a-1', 'manual')
    const d = collect()
    await run('/status', d.emit)
    expect(d.text()).toContain('Thinking: high')
    expect(runner).not.toHaveBeenCalled()
  })

  it('ends a local command with a typed done event carrying its reply and zero usage', async () => {
    const { turnFor } = build(vi.fn<TurnRunner>())
    const c = collect()
    await turnFor('c1')('/think high', c.emit)
    expect(c.events.at(-1)).toEqual({
      type: 'done',
      result: 'Thinking level set to high.',
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 0,
    })
  })

  it('/stop cancels the running turn and /steer reaches it; both say so when nothing runs', async () => {
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    const runner: TurnRunner = (_m, _e, signal) =>
      new Promise((resolve) => {
        started()
        signal?.addEventListener('abort', () => resolve({ ok: false, code: 'turn_cancelled', reason: 'stopped' }))
      })
    const { turnFor, sent } = build(runner)
    const run = turnFor('c1')
    const idle = collect()
    await run('/stop', idle.emit)
    expect(idle.text()).toBe('Nothing is running to stop.')
    const idleSteer = collect()
    await run('/steer go left', idleSteer.emit)
    expect(idleSteer.text()).toContain('Nothing is running')

    const turn = run('long task', collect().emit)
    await running
    const steer = collect()
    await run('/steer go left', steer.emit)
    expect(steer.text()).toBe('Steering the running turn.')
    expect(sent).toEqual([{ note: 'go left', queueMode: 'steer' }])
    const stop = collect()
    await run('/stop', stop.emit)
    expect(stop.text()).toBe('Stopped the running turn.')
    expect(await turn).toMatchObject({ ok: false, code: 'turn_cancelled' })
  })

  it('refuses /model <id> without switching and leaves /stop with an argument to the model', async () => {
    const runner = vi.fn<TurnRunner>(async () => ({ ok: true }))
    const { turnFor } = build(runner)
    const run = turnFor('c1')
    const a = collect()
    await run('/model other-model', a.emit)
    expect(a.text()).toContain('not supported')
    expect(runner).not.toHaveBeenCalled()
    await run('/stop now', collect().emit)
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('/new and /reset start the conversation afresh, stopping its running turn and dropping its thinking level', async () => {
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    const runner: TurnRunner = (_m, _e, signal) =>
      new Promise((resolve) => {
        started()
        signal?.addEventListener('abort', () => resolve({ ok: false, code: 'turn_cancelled', reason: 'stopped' }))
      })
    const { turnFor, reset } = build(runner)
    const run = turnFor('c-new')
    await run('/think high', collect().emit)
    const turn = run('a long task', collect().emit)
    await running

    const a = collect()
    expect(await run('/new', a.emit)).toEqual({ ok: true })
    expect(a.text()).toBe(NEW_CONVERSATION_REPLY)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(await turn).toMatchObject({ ok: false, code: 'turn_cancelled' })
    const status = collect()
    await run('/status', status.emit)
    expect(status.text()).toContain('Thinking: default')

    await run('/reset', collect().emit)
    expect(reset).toHaveBeenCalledTimes(2)
  })

  it('leaves /new with an argument, and /new on a chat with no reset, to the model', async () => {
    const runner = vi.fn<TurnRunner>(async () => ({ ok: true }))
    const withReset = build(runner)
    await withReset.turnFor('c-arg')('/new feature ideas', collect().emit)
    expect(withReset.reset).not.toHaveBeenCalled()
    await build(runner, false).turnFor('c-none')('/new', collect().emit)
    expect(runner).toHaveBeenCalledTimes(2)
  })

  it('/help and /commands list every command the chat answers, and no other', async () => {
    const full = collect()
    await build(vi.fn<TurnRunner>()).turnFor('c-help')('/help', full.emit)
    expect(full.text().split('\n')).toEqual([
      'Commands answered without the model:',
      '/status - the model and surface of this chat',
      '/model - the model this chat runs; /model list: the recommended models',
      '/think - the thinking level of this session',
      '/compact - summarize the conversation so far',
      '/stop - stop the turn that is running',
      '/steer - redirect the turn that is running',
      '/new, /reset - start a new conversation',
      '/help, /commands - this list',
    ])
    const alias = collect()
    await build(vi.fn<TurnRunner>()).turnFor('c-help')('/commands', alias.emit)
    expect(alias.text()).toBe(full.text())
    const bare = collect()
    await build(vi.fn<TurnRunner>(), false).turnFor('c-help')('/help', bare.emit)
    expect(bare.text()).not.toContain('/new')
  })
})
