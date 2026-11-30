// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import type { UIMessage } from 'loopzero/client'

// Mock the agent client. The framework's store owns the conversation `thread`; the hook is a thin
// projection, so the mock's `thread` and `status` are driven here and the test asserts what the hook
// reports and what it passes on.
const send = vi.fn()
const abort = vi.fn()
const approve = vi.fn(() => Promise.resolve())
const useAgent = vi.fn()
let agentThread: UIMessage[] = []
let agentStatus = 'idle'
vi.mock('loopzero/client', () => ({
  useAgent: (...args: unknown[]) => {
    useAgent(...args)
    return {
      thread: agentThread,
      send,
      status: agentStatus,
      abort,
      error: undefined,
      pendingApprovals: [],
      approve,
    }
  },
}))

const { useChatTranscript } = await import('./use-transcript')

const SAVED: UIMessage[] = [
  { id: 'u-0', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
  { id: 'a-0', role: 'assistant', parts: [{ type: 'text', text: 'hello there' }] },
]

describe('useChatTranscript', () => {
  it('is empty before the first message', () => {
    agentThread = []
    agentStatus = 'idle'
    const { result } = renderHook(() => useChatTranscript('conversation-1', []))
    expect(result.current.thread).toEqual([])
    expect(result.current.isEmpty).toBe(true)
  })

  it('continues the conversation it is given: same id, saved messages', () => {
    agentThread = SAVED
    agentStatus = 'idle'
    const { result } = renderHook(() => useChatTranscript('conversation-1', SAVED))
    expect(useAgent).toHaveBeenLastCalledWith('/api/agents/chat', {
      chatId: 'conversation-1',
      initialThread: SAVED,
    })
    expect(result.current.thread).toEqual(SAVED)
    expect(result.current.isEmpty).toBe(false)
  })

  it('is not empty while the first reply is on its way', () => {
    agentThread = []
    agentStatus = 'streaming'
    const { result } = renderHook(() => useChatTranscript('conversation-1', []))
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.isEmpty).toBe(false)
  })

  it('sendMessage hands the text to the store, which appends the user turn', () => {
    agentThread = []
    agentStatus = 'idle'
    const { result } = renderHook(() => useChatTranscript('conversation-1', []))
    act(() => result.current.sendMessage('hello'))
    expect(send).toHaveBeenCalledWith({ message: 'hello' })
  })

  it('stop aborts the reply in flight', () => {
    agentStatus = 'streaming'
    const { result } = renderHook(() => useChatTranscript('conversation-1', []))
    act(() => result.current.stop())
    expect(abort).toHaveBeenCalled()
  })

  it('decide answers an approval with the choice made', () => {
    const { result } = renderHook(() => useChatTranscript('conversation-1', []))
    act(() => result.current.decide('approval-9', false))
    expect(approve).toHaveBeenCalledWith('approval-9', { approved: false })
  })
})
