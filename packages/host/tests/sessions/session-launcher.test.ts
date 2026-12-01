import { describe, expect, it } from 'vitest'

import { createSessionLauncher, type SessionChat } from '../../src/sessions/index.js'

const origin: SessionChat = { platform: 'telegram', channelId: '42', channelType: 'dm' }
const group: SessionChat = { platform: 'telegram', channelId: '-100', channelType: 'group' }

function fixture(start: (message: string) => Promise<void> = async () => undefined) {
  const opened: SessionChat[] = []
  const started: string[] = []
  const launcher = createSessionLauncher({
    allowedChats: (from) => [...(from === undefined ? [] : [from]), group],
    open: async (chat) => {
      opened.push(chat)
      return { sessionKey: `key-${chat.channelId}`, sessionId: `agent-${chat.channelId}-g1` }
    },
    start: async (_chat, _session, message) => {
      started.push(message)
      await start(message)
    },
  })
  return { launcher, opened, started }
}

describe('createSessionLauncher', () => {
  it('opens a session in an allowed chat and starts its first turn on the message', async () => {
    const { launcher, opened, started } = fixture()
    const created = await launcher.create({ message: ' research flights ', chat: group }, origin)
    expect(created).toEqual({
      sessionKey: 'key--100',
      sessionId: 'agent--100-g1',
      chat: group,
      runStarted: true,
    })
    expect(opened).toEqual([group])
    expect(started).toEqual(['research flights'])
  })

  it("creates the session in the requester's own chat when no chat is named", async () => {
    const { launcher } = fixture()
    expect(await launcher.create({ message: 'hi' }, origin)).toMatchObject({
      chat: origin,
      runStarted: true,
    })
  })

  it('creates an idle session with no message and starts no turn', async () => {
    const { launcher, started } = fixture()
    expect(await launcher.create({ chat: group }, origin)).toMatchObject({ runStarted: false })
    expect(started).toEqual([])
  })

  it('reports a first turn that failed to start, keeping the session it opened', async () => {
    const { launcher } = fixture(async () => {
      throw new Error('model unreachable')
    })
    expect(await launcher.create({ message: 'go', chat: group }, origin)).toEqual({
      sessionKey: 'key--100',
      sessionId: 'agent--100-g1',
      chat: group,
      runStarted: false,
      runError: 'model unreachable',
    })
  })

  it('refuses a chat outside the allowed ones, listing them, and opens nothing', async () => {
    const { launcher, opened } = fixture()
    await expect(
      launcher.create(
        { message: 'go', chat: { platform: 'discord', channelId: '7', channelType: 'dm' } },
        origin,
      ),
    ).rejects.toMatchObject({
      code: 'target_not_allowed',
      message: expect.stringContaining('allowed: telegram:dm:42, telegram:group:-100'),
    })
    expect(opened).toEqual([])
  })

  it('needs a chat when the request comes from no chat', async () => {
    const { launcher } = fixture()
    await expect(launcher.create({ message: 'go' })).rejects.toMatchObject({
      code: 'target_required',
    })
  })

  it('refuses a blank first message', async () => {
    const { launcher } = fixture()
    await expect(launcher.create({ message: '   ' }, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    })
  })
})
