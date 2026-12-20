'use client'

import { useEffect, useRef, useState } from 'react'
import { AgentErrorCard } from 'loopzero-ui'
import { Metadata, type UIMessage } from 'loopzero/client'

import { ApprovalRequest } from './components/ApprovalRequest'
import { ChatPanel } from './components/ChatPanel'
import { Composer } from './components/Composer'
import { WelcomeScreen } from './components/WelcomeScreen'
import { useConversations } from './hooks/use-conversations'
import { useChatTranscript } from './hooks/use-transcript'
import { reportedModel } from '../shared/model-label'

/**
 * The chat. This route is the composition root: it picks the conversation on screen and hands it
 * to `Chat`, which owns the message box and lays out the pieces.
 *
 * Everything here works: replies stream, Stop stops, conversations are kept and reopened, and the
 * suggestions send real messages. Edit `agents/chat.ts` to pick your model and add tools; grow the
 * UI by adding components under `app/components/`.
 *
 * Add a SCREEN: routing is file-based, so a screen is a folder under `app/` with a `page.tsx`
 * (`app/settings/page.tsx` is `/settings`; `app/users/[id]/page.tsx` is `/users/:id`). Run
 * `loopzero generate page <name>`, then link to it from `app/components/Sidebar.tsx`. This route is
 * `/` (see the example `app/about/page.tsx`).
 */
export default function Page() {
  const { activeId, activeThread, saveActiveThread } = useConversations()
  return (
    <>
      <Metadata title="LoopZero agent" description="Chat with your LoopZero agent." />
      {/*
        The `key` is what opens a conversation: a new id remounts `Chat`, which then starts from
        that conversation's saved messages and continues it on the server under the same id.
      */}
      <Chat
        key={activeId}
        conversationId={activeId}
        initialThread={activeThread}
        onThreadChange={saveActiveThread}
      />
    </>
  )
}

function Chat({
  conversationId,
  initialThread,
  onThreadChange,
}: {
  conversationId: string
  initialThread: readonly UIMessage[]
  onThreadChange: (thread: readonly UIMessage[]) => void
}) {
  const [composerValue, setComposerValue] = useState('')
  const {
    thread,
    isStreaming,
    hasError,
    error,
    isEmpty,
    sendMessage,
    stop,
    pendingApprovals,
    decide,
  } = useChatTranscript(conversationId, initialThread)

  // Keep the saved copy current: when a message is added and again when the reply is complete.
  // The callback is read through a ref because it changes on every save, and an effect that
  // depended on it would save in a loop.
  const save = useRef(onThreadChange)
  save.current = onThreadChange
  useEffect(() => {
    if (!isStreaming) save.current(thread)
    // `thread` is read when the effect runs; its length and the streaming flag decide when.
  }, [thread.length, isStreaming])

  function handleSubmit(value: string) {
    const trimmed = value.trim()
    if (!trimmed) return
    sendMessage(trimmed)
    setComposerValue('')
  }

  const composer = (
    <Composer
      value={composerValue}
      onValueChange={setComposerValue}
      onSubmit={handleSubmit}
      running={isStreaming}
      onStop={stop}
      model={reportedModel(thread)}
      autoFocus
    />
  )

  if (isEmpty && !hasError) {
    return <WelcomeScreen composer={composer} onStarter={handleSubmit} />
  }

  return (
    // The chat is the page that does NOT want the shell's scroll: the messages scroll inside
    // themselves and the message box stays at the bottom, which `overflow-hidden` produces. It is
    // declared here instead of being imposed on every page from the layout (#484). `h-full` fills
    // the routed slot; `min-h-0` lets the box shrink below its content so the inner scroll works.
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <ChatPanel thread={thread} isStreaming={isStreaming} />
      <div className="mx-auto w-full max-w-3xl pb-3 max-md:px-4 md:px-6">
        {pendingApprovals.map((approval) => (
          <ApprovalRequest
            key={approval.approvalId}
            question={approval.question ?? `Allow ${approval.toolName ?? 'this action'}?`}
            input={approval.input}
            onDecision={(approved) => decide(approval.approvalId, approved)}
          />
        ))}
        {hasError && (
          <div className="mb-3">
            <AgentErrorCard
              kind="network"
              title="The reply stopped with an error"
              detail={error?.message ?? 'Something went wrong. Send your message again.'}
            />
          </div>
        )}
        {composer}
        <p className="mt-2 text-center text-muted-foreground text-xs">
          Replies can be wrong. Check anything that matters.
        </p>
      </div>
    </div>
  )
}
