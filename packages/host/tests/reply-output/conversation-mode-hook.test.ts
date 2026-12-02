import type { MessageEvent, PreInboundContext } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  createConversationModeHook,
  type ConversationModeHookOptions,
  ReplyOutputError,
} from '../../src/reply-output/index.js'

type Mode = 'off' | 'tokens' | 'full'

const OPTIONS: ConversationModeHookOptions<Mode> = {
  name: 'app-usage',
  command: 'usage',
  modes: ['off', 'tokens', 'full'],
  defaultMode: 'off',
  keyOf: (event) => `${event.platform}:${event.channel.type}:${event.channel.id}`,
  usageReply: 'Use /usage off, /usage tokens or /usage full.',
  changedReply: (mode) => `Usage footer is now ${mode}.`,
}

function message(
  text: string,
  channel: MessageEvent['channel'] = { id: 'c-1', type: 'dm' },
): MessageEvent {
  const event: Pick<MessageEvent, 'platform' | 'channel' | 'text'> = {
    platform: 'telegram',
    channel,
    text,
  }
  return event as MessageEvent
}

async function send(
  hook: ReturnType<typeof createConversationModeHook<Mode>>,
  event: MessageEvent,
): Promise<unknown> {
  const context: Pick<PreInboundContext, 'event'> = { event }
  return hook.hook.pre_inbound?.(context as PreInboundContext)
}

describe('createConversationModeHook', () => {
  it('starts every conversation on the default mode', () => {
    expect(createConversationModeHook(OPTIONS).modeFor(message('hi'))).toBe('off')
  })

  it('sets the mode of the conversation and answers without reaching the agent', async () => {
    const modes = createConversationModeHook(OPTIONS)
    expect(await send(modes, message('/usage full'))).toEqual({
      block: true,
      message: 'Usage footer is now full.',
    })
    expect(modes.modeFor(message('hi'))).toBe('full')
  })

  it('keeps each conversation on its own mode', async () => {
    const modes = createConversationModeHook(OPTIONS)
    await send(modes, message('/usage tokens'))
    expect(modes.modeFor(message('hi', { id: 'group-1', type: 'group' }))).toBe('off')
  })

  it('returns a conversation to the default mode', async () => {
    const modes = createConversationModeHook(OPTIONS)
    await send(modes, message('/usage full'))
    expect(await send(modes, message('/usage off'))).toEqual({
      block: true,
      message: 'Usage footer is now off.',
    })
    expect(modes.modeFor(message('hi'))).toBe('off')
  })

  it.each(['/usage', '/usage loud'])(
    'answers %s with the usage reply and changes nothing',
    async (text) => {
      const modes = createConversationModeHook(OPTIONS)
      expect(await send(modes, message(text))).toEqual({ block: true, message: OPTIONS.usageReply })
      expect(modes.modeFor(message('hi'))).toBe('off')
    },
  )

  it('lets other commands and multi-line messages through as ordinary messages', async () => {
    const modes = createConversationModeHook(OPTIONS)
    expect(await send(modes, message('/help'))).toBeUndefined()
    expect(await send(modes, message('/usage full\nand explain it'))).toBeUndefined()
    expect(modes.modeFor(message('hi'))).toBe('off')
  })

  it('names the hook as given', () => {
    expect(createConversationModeHook(OPTIONS).hook.name).toBe('app-usage')
  })

  it('refuses a default mode that is not one of the modes', () => {
    const build = () => createConversationModeHook({ ...OPTIONS, modes: ['tokens'] })
    expect(build).toThrow(ReplyOutputError)
    expect(build).toThrow(/default mode "off" is not one of the modes of \/usage/)
  })

  it('refuses an empty command', () => {
    expect(() => createConversationModeHook({ ...OPTIONS, command: ' ' })).toThrow(
      expect.objectContaining({ code: 'invalid_conversation_mode' }),
    )
  })
})
