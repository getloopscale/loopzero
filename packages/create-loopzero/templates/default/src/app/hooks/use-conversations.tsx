'use client'

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { type UIMessage } from 'loopzero/client'

import {
  loadConversations,
  newConversationId,
  removeConversation,
  saveConversations,
  upsertConversation,
  type Conversation,
} from '../lib/conversations'

/**
 * The conversation list, shared by the sidebar (which shows it) and the chat page (which writes to
 * it). The layout mounts the provider once, so both read the same state.
 */
export interface ConversationsValue {
  conversations: Conversation[]
  /** The conversation on screen. A new chat has an id but is not in the list until it has a message. */
  activeId: string
  /** The saved thread of the active conversation, or an empty one for a new chat. */
  activeThread: UIMessage[]
  /** False after the browser refused a write. The sidebar says so. */
  historyIsKept: boolean
  startNewChat: () => void
  openConversation: (id: string) => void
  deleteConversation: (id: string) => void
  /** Record the current thread of the active conversation. Called as replies finish. */
  saveActiveThread: (thread: readonly UIMessage[]) => void
}

const ConversationsContext = createContext<ConversationsValue | null>(null)

export function ConversationsProvider({ children }: { children: ReactNode }) {
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    typeof window === 'undefined' ? [] : loadConversations(window.localStorage),
  )
  const [activeId, setActiveId] = useState(newConversationId)
  const [historyIsKept, setHistoryIsKept] = useState(true)

  const commit = useCallback((next: Conversation[]) => {
    setConversations(next)
    setHistoryIsKept(saveConversations(window.localStorage, next))
  }, [])

  const startNewChat = useCallback(() => setActiveId(newConversationId()), [])
  const openConversation = useCallback((id: string) => setActiveId(id), [])

  const deleteConversation = useCallback(
    (id: string) => {
      commit(removeConversation(conversations, id))
      if (id === activeId) setActiveId(newConversationId())
    },
    [activeId, commit, conversations],
  )

  const saveActiveThread = useCallback(
    (thread: readonly UIMessage[]) => {
      if (thread.length === 0) return
      commit(upsertConversation(conversations, activeId, thread, Date.now()))
    },
    [activeId, commit, conversations],
  )

  const value = useMemo<ConversationsValue>(
    () => ({
      conversations,
      activeId,
      activeThread:
        conversations.find((conversation) => conversation.id === activeId)?.thread ?? [],
      historyIsKept,
      startNewChat,
      openConversation,
      deleteConversation,
      saveActiveThread,
    }),
    [
      conversations,
      activeId,
      historyIsKept,
      startNewChat,
      openConversation,
      deleteConversation,
      saveActiveThread,
    ],
  )

  return <ConversationsContext.Provider value={value}>{children}</ConversationsContext.Provider>
}

export function useConversations(): ConversationsValue {
  const value = useContext(ConversationsContext)
  if (value === null) {
    throw new Error(
      'useConversations must be used inside <ConversationsProvider> (see app/layout.tsx)',
    )
  }
  return value
}
