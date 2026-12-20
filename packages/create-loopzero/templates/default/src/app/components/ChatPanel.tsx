import { useEffect, useRef, useState } from 'react'
import { AgentStreaming, ChatMessage, ChatThread, type PartRendererMap } from 'loopzero-ui'
import { Button } from 'loopzero-ui'
import { type UIMessage } from 'loopzero/client'
import { ArrowDown } from 'lucide-react'

import { reportedModel } from '../../shared/model-label'
import { messageText } from '../lib/conversations'
import { toRenderable } from '../lib/renderable'
import { MessageActions } from './MessageActions'
import { ToolActivity } from './ToolActivity'

/** How close to the end still counts as "reading the latest", in pixels. */
const NEAR_BOTTOM = 96

/** Tool calls are one folded line each. See `ToolActivity`. */
const PART_RENDERERS: PartRendererMap = {
  tool: (part) => <ToolActivity part={part} />,
}

/**
 * The conversation: what was said, the reply as it arrives, and a way back to the end.
 *
 * It follows a reply while the reader is at the end and stops following the moment they scroll up
 * to read something, which is what makes a long streamed answer readable.
 *
 * Presentational: it receives the transcript. All state lives in `hooks/use-transcript.ts`.
 */
export function ChatPanel({ thread, isStreaming }: { thread: UIMessage[]; isStreaming: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [awayFromEnd, setAwayFromEnd] = useState(false)

  function jumpToEnd() {
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
  }

  function onScroll() {
    const element = scroller.current
    if (!element) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    following.current = distance < NEAR_BOTTOM
    setAwayFromEnd(!following.current)
  }

  // Runs after every render: a streamed reply grows without the thread changing length.
  useEffect(() => {
    if (following.current) jumpToEnd()
  })

  const last = thread.at(-1)
  // The reply has not started yet: the last thing on screen is still the user's own message.
  const waitingForFirstToken = isStreaming && last?.role === 'user'

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl pt-4 pb-8 max-md:px-4 md:px-6">
          <ChatThread className="gap-6">
            {thread.map((message) => {
              const isReplyInFlight = isStreaming && message === last
              const text = message.role === 'assistant' ? messageText(message) : ''
              return (
                <ChatMessage
                  key={message.id}
                  message={toRenderable(message)}
                  variant={message.role === 'assistant' ? 'flat' : undefined}
                  partRenderers={PART_RENDERERS}
                  className={message.role === 'user' ? 'max-w-[85%]' : 'max-w-full'}
                  actions={
                    text.length > 0 && !isReplyInFlight ? <MessageActions text={text} /> : undefined
                  }
                />
              )
            })}
            {waitingForFirstToken && <AgentStreaming model={reportedModel(thread)} />}
          </ChatThread>
        </div>
      </div>
      {awayFromEnd && (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          onClick={() => {
            following.current = true
            scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
          }}
          aria-label="Go to the latest message"
          title="Go to the latest message"
          className="-translate-x-1/2 absolute bottom-3 left-1/2 rounded-full bg-card max-md:size-11!"
        >
          <ArrowDown className="size-4" aria-hidden />
        </Button>
      )}
    </div>
  )
}
