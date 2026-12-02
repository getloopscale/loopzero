import { describe, expect, it, vi } from 'vitest'

import {
  createCommandRegistry,
  createTurnControl,
  DEFAULT_TURN_COMMAND_REPLIES,
  sessionCommands,
  turnCommandHandlers,
  TurnControlError,
} from '../../src/commands/index.js'

const LEVELS = ['off', 'low', 'high'] as const

describe('createTurnControl', () => {
  it('counts the turns of each conversation until they end', () => {
    const control = createTurnControl()
    const a = control.begin('chat-a')
    control.begin('chat-a')
    control.begin('chat-b')
    expect(control.running('chat-a')).toBe(2)
    a.end()
    a.end()
    expect(control.running('chat-a')).toBe(1)
    expect(control.running('chat-b')).toBe(1)
    expect(control.running('chat-c')).toBe(0)
  })

  it('stop cancels every cancellable turn of the conversation and no other', async () => {
    const control = createTurnControl()
    const cancelA = vi.fn()
    const cancelB = vi.fn(async () => undefined)
    const other = vi.fn()
    const a = control.begin('chat-a', { cancel: cancelA })
    const b = control.begin('chat-a', { cancel: cancelB })
    const uncancellable = control.begin('chat-a')
    control.begin('chat-b', { cancel: other })
    expect(await control.stop('chat-a')).toBe(2)
    expect(cancelA).toHaveBeenCalledTimes(1)
    expect(cancelB).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
    expect([a.cancelled, b.cancelled, uncancellable.cancelled]).toEqual([true, true, false])
  })

  it('does not cancel or count again a turn a first stop cancelled and that is still settling', async () => {
    const control = createTurnControl()
    const cancel = vi.fn()
    control.begin('chat-a', { cancel })
    expect(await control.stop('chat-a')).toBe(1)
    expect(await control.stop('chat-a')).toBe(0)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('stop resolves 0 when nothing runs', async () => {
    expect(await createTurnControl().stop('idle')).toBe(0)
  })

  it('cancels a turn at once when its cancel arrives after a /stop that already marked it', async () => {
    const control = createTurnControl()
    const turn = control.begin('chat-a', { cancel: () => undefined })
    await control.stop('chat-a')
    const late = vi.fn()
    await turn.attach({ cancel: late })
    expect(late).toHaveBeenCalledTimes(1)
  })

  it('tries every turn and rejects with cancel_failed when a cancel throws', async () => {
    const control = createTurnControl()
    const failure = new Error('socket closed')
    const ok = vi.fn()
    control.begin('chat-a', { cancel: () => Promise.reject(failure) })
    control.begin('chat-a', { cancel: ok })
    const stopping = control.stop('chat-a')
    await expect(stopping).rejects.toBeInstanceOf(TurnControlError)
    await expect(stopping).rejects.toMatchObject({
      code: 'cancel_failed',
      key: 'chat-a',
      cause: failure,
    })
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('reports a cancelled turn as cancelled, never as failed, and a failure as failed', async () => {
    const control = createTurnControl()
    const stopped = control.begin('chat-a', { cancel: () => undefined })
    const failed = control.begin('chat-b')
    const answered = control.begin('chat-c')
    await control.stop('chat-a')
    const error = new Error('run cancelled')
    expect(stopped.settle({ error })).toEqual({ kind: 'cancelled' })
    expect(failed.settle({ error })).toEqual({ kind: 'failed', error })
    expect(answered.settle()).toEqual({ kind: 'answered' })
  })

  it('steer injects the note into the latest steerable turn, and says false when none runs', async () => {
    const control = createTurnControl()
    expect(await control.steer('chat-a', 'go left')).toBe(false)
    const first = vi.fn(async () => undefined)
    const second = vi.fn(async () => undefined)
    control.begin('chat-a', { steer: first })
    control.begin('chat-a')
    const latest = control.begin('chat-a')
    await latest.attach({ steer: second })
    expect(await control.steer('chat-a', 'go left')).toBe(true)
    expect(second).toHaveBeenCalledWith('go left')
    expect(first).not.toHaveBeenCalled()
  })

  it('does not steer a turn that was cancelled', async () => {
    const control = createTurnControl()
    const steer = vi.fn(async () => undefined)
    control.begin('chat-a', { cancel: () => undefined, steer })
    await control.stop('chat-a')
    expect(await control.steer('chat-a', 'go on')).toBe(false)
    expect(steer).not.toHaveBeenCalled()
  })

  it('keeps an effort level per conversation, matched without regard to case, and tells onEffort', () => {
    const onEffort = vi.fn()
    const control = createTurnControl({ effortLevels: LEVELS, onEffort })
    expect(control.setEffort('chat-a', ' HIGH ')).toBe('high')
    expect(control.effort('chat-a')).toBe('high')
    expect(control.effort('chat-b')).toBeUndefined()
    expect(onEffort).toHaveBeenCalledWith('chat-a', 'high')
  })

  it('refuses an effort level it does not know with invalid_effort', () => {
    const control = createTurnControl({ effortLevels: LEVELS })
    expect(() => control.setEffort('chat-a', 'ultra')).toThrow(TurnControlError)
    expect(() => control.setEffort('chat-a', 'ultra')).toThrow(/expected one of off, low, high/)
    expect(control.effort('chat-a')).toBeUndefined()
  })

  it('reset cancels the running turns, resets the session, then forgets the effort', async () => {
    const onEffort = vi.fn()
    const control = createTurnControl({ effortLevels: LEVELS, onEffort })
    control.setEffort('chat-a', 'high')
    const order: string[] = []
    const turn = control.begin('chat-a', {
      cancel: () => {
        order.push('cancel')
      },
    })
    const result = await control.reset('chat-a', async () => {
      order.push('reset')
    })
    expect(result).toEqual({ stopped: 1 })
    expect(order).toEqual(['cancel', 'reset'])
    expect(turn.cancelled).toBe(true)
    expect(control.effort('chat-a')).toBeUndefined()
    expect(onEffort).toHaveBeenLastCalledWith('chat-a', undefined)
  })

  it('keeps the effort when the session reset fails, and rejects with that error', async () => {
    const control = createTurnControl({ effortLevels: LEVELS })
    control.setEffort('chat-a', 'low')
    const failure = new Error('generations file is read-only')
    await expect(control.reset('chat-a', () => Promise.reject(failure))).rejects.toBe(failure)
    expect(control.effort('chat-a')).toBe('low')
  })
})

describe('turnCommandHandlers', () => {
  interface Exchange {
    readonly key: string
    readonly replies: string[]
    failure?: unknown
  }
  const exchange = (key = 'chat-a'): Exchange => ({ key, replies: [] })

  function registry(
    control = createTurnControl({ effortLevels: LEVELS }),
    resetSession?: (x: Exchange) => Promise<void>,
  ) {
    const handlers = turnCommandHandlers<Exchange>(control, {
      keyOf: (x) => x.key,
      say: (x, text, failure) => {
        x.replies.push(text)
        if (failure !== undefined) x.failure = failure.error
      },
      ...(resetSession === undefined ? {} : { resetSession }),
    })
    return { control, commands: createCommandRegistry(sessionCommands(handlers)) }
  }

  it('/stop answers whether it stopped a turn, and how many', async () => {
    const { control, commands } = registry()
    const idle = exchange()
    await commands.dispatch('/stop', idle)
    expect(idle.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.stopIdle])
    const turn = control.begin('chat-a', { cancel: () => undefined })
    const one = exchange()
    await commands.dispatch('/stop', one)
    expect(one.replies).toEqual(['Stopped the running turn.'])
    expect(turn.settle({ error: new Error('aborted') })).toEqual({ kind: 'cancelled' })
    control.begin('chat-a', { cancel: () => undefined })
    control.begin('chat-a', { cancel: () => undefined })
    const two = exchange()
    await commands.dispatch('/stop', two)
    expect(two.replies).toEqual(['Stopped 2 running turns.'])
  })

  it('/steer reaches the running turn, and answers idle or usage otherwise', async () => {
    const { control, commands } = registry()
    const usage = exchange()
    // `sessionCommands` routes a bare `/steer` nowhere (its argument is required); a surface that
    // relaxes that shape hands the empty argument to the handler.
    await turnCommandHandlers<Exchange>(control, {
      keyOf: (x) => x.key,
      say: (x, text) => {
        x.replies.push(text)
      },
    }).steer?.('  ', usage)
    const idle = exchange()
    await commands.dispatch('/steer go left', idle)
    const steer = vi.fn(async () => undefined)
    control.begin('chat-a', { steer })
    const steered = exchange()
    await commands.dispatch('/steer go left', steered)
    expect(usage.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.steerUsage])
    expect(idle.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.steerIdle])
    expect(steered.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.steered])
    expect(steer).toHaveBeenCalledWith('go left')
  })

  it('/think sets a known level and answers the usage line for any other', async () => {
    const { control, commands } = registry()
    const set = exchange()
    await commands.dispatch('/think High', set)
    const refused = exchange()
    await commands.dispatch('/think ultra', refused)
    expect(set.replies).toEqual(['Thinking level set to high.'])
    expect(refused.replies).toEqual(['Usage: /think off|low|high (only these levels)'])
    expect(control.effort('chat-a')).toBe('high')
  })

  it('leaves /think out when the control has no effort levels, and /new out without a session reset', async () => {
    const handlers = turnCommandHandlers(createTurnControl(), {
      keyOf: () => 'k',
      say: () => undefined,
    })
    expect(Object.keys(handlers).sort((a, b) => a.localeCompare(b))).toEqual(['steer', 'stop'])
  })

  it('/new stops the running turn, resets the session and forgets the effort', async () => {
    const resetSession = vi.fn(async () => undefined)
    const { control, commands } = registry(undefined, resetSession)
    control.setEffort('chat-a', 'high')
    const turn = control.begin('chat-a', { cancel: () => undefined })
    const x = exchange()
    await commands.dispatch('/new', x)
    expect(x.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.newConversation])
    expect(resetSession).toHaveBeenCalledWith(x)
    expect(turn.cancelled).toBe(true)
    expect(control.effort('chat-a')).toBeUndefined()
  })

  it('/new that could not reset answers one failure line, with the error, and rethrows it unchanged', async () => {
    const failure = new Error('sessions.json is not writable')
    const { commands } = registry(undefined, () => Promise.reject(failure))
    const x = exchange()
    await expect(commands.dispatch('/new', x)).rejects.toBe(failure)
    expect(x.replies).toEqual([DEFAULT_TURN_COMMAND_REPLIES.resetFailed])
    expect(x.failure).toBe(failure)
  })

  it('takes replacement replies', async () => {
    const control = createTurnControl()
    const x = exchange()
    const handlers = turnCommandHandlers<Exchange>(control, {
      keyOf: (e) => e.key,
      say: (e, text) => {
        e.replies.push(text)
      },
      replies: { stopIdle: 'Idle.' },
    })
    await handlers.stop?.(x)
    expect(x.replies).toEqual(['Idle.'])
  })
})
