import { useAgent } from 'loopzero/client'
import { useEffect, useRef, useState } from 'react'

import { answerRequest } from '../lib/api'

/** The sentence the server wrote, without the request the client puts in front of it. */
function reasonOf(error: { message: string } | null | undefined): string {
  const reason = error?.message.replace(/^Agent request to \S+ failed: \d+\.? ?/, '')
  return reason || 'The reply stopped before the end.'
}

/**
 * A turn with a bot. The server keeps the conversation, so this holds only the turn being written:
 * when it ends, the stored conversation is read again and takes its place.
 */
export function useConversation(sessionId: string, onChange: () => Promise<void>) {
  const { thread, send, status, abort, reset, error } = useAgent<{ message: string }>(
    '/api/agents/bot',
    { chatId: sessionId },
  )
  const [problem, setProblem] = useState<string>()
  const [answering, setAnswering] = useState(false)
  const streaming = status === 'streaming'

  const settle = useRef({ onChange, reset })
  settle.current = { onChange, reset }
  useEffect(() => {
    if (status !== 'done' && status !== 'error') return
    if (status === 'error') setProblem(reasonOf(error))
    let current = true
    void settle.current.onChange().then(() => {
      if (current) settle.current.reset()
    })
    return () => {
      current = false
    }
  }, [status, error])

  function say(text: string) {
    setProblem(undefined)
    send({ message: text })
  }

  async function answer(id: string, approved: boolean) {
    setProblem(undefined)
    setAnswering(true)
    try {
      await answerRequest(id, approved)
    } finally {
      setAnswering(false)
      await onChange()
    }
  }

  return { live: thread, streaming, answering, problem, say, stop: abort, answer }
}
