import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { useAgent } from '../../src/client/use-agent.js'
import type { AgentTransport } from '../../src/client/transport.js'

/** What `sendMessages` is called with, read off the transport's own type so the fixture cannot drift from it. */
type SendMessagesOptions = Parameters<AgentTransport['sendMessages']>[0]

/** A transport that records the conversation id of every send and ends the stream at once. */
function recordingTransport(): { transport: AgentTransport; chatIds: (string | undefined)[] } {
  const chatIds: (string | undefined)[] = []
  const transport = {
    sendMessages: (options: SendMessagesOptions) => {
      chatIds.push(options.chatId)
      return Promise.resolve(new ReadableStream({ start: (controller) => controller.close() }))
    },
  } as unknown as AgentTransport
  return { transport, chatIds }
}

function sendOnce(transport: AgentTransport, chatId?: string): void {
  function Probe() {
    useAgent<{ message: string }>(transport, { chatId }).send({ message: 'hello' })
    return null
  }
  renderToString(createElement(Probe))
}

describe('useAgent chatId', () => {
  it('sends the supplied conversation id, so a reloaded page continues the same session', () => {
    const { transport, chatIds } = recordingTransport()
    sendOnce(transport, 'conversation-7')
    expect(chatIds).toEqual(['conversation-7'])
  })

  it('draws a fresh id when none is supplied', () => {
    const { transport, chatIds } = recordingTransport()
    sendOnce(transport)
    expect(chatIds).toHaveLength(1)
    expect(chatIds[0]).toMatch(/^[0-9a-f-]{36}$/)
  })
})
