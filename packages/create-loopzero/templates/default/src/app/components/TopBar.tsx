import { Button } from '@getloopscale/ui'
import { PanelLeft, SquarePen } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'

import { AGENT } from '../../shared/agent'
import { useConversations } from '../hooks/use-conversations'

/**
 * The slim bar above the page: the button that opens the conversation list, a shortcut to a new
 * chat for when the list is closed, and the name of what is on screen.
 *
 * Its right end is left empty on purpose. In development the LoopZero devtools button sits there
 * (`devtools.position` in `loopzero.config.ts`), and a control under it could not be clicked.
 */
export function TopBar({
  sidebarShowing,
  onOpenSidebar,
}: {
  sidebarShowing: boolean
  onOpenSidebar: () => void
}) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { conversations, activeId, startNewChat } = useConversations()
  const active = conversations.find((conversation) => conversation.id === activeId)
  const title = pathname === '/' ? (active?.title ?? 'New chat') : AGENT.name
  // On a wide screen these two live in the list while it is showing. See `Sidebar` for the `!`.
  const whenListIsShowing = sidebarShowing ? 'md:hidden!' : ''

  return (
    <header className="flex h-14 shrink-0 items-center gap-1 pr-16 max-md:pl-2 md:pl-3">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onOpenSidebar}
        aria-label="Open the menu"
        title="Open the menu"
        className={`max-md:size-11! ${whenListIsShowing}`}
      >
        <PanelLeft className="size-4" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => {
          startNewChat()
          void navigate('/')
        }}
        aria-label="New chat"
        title="New chat"
        className={`max-md:size-11! ${whenListIsShowing}`}
      >
        <SquarePen className="size-4" aria-hidden />
      </Button>
      <h1 className="min-w-0 flex-1 truncate px-2 font-medium text-sm">{title}</h1>
    </header>
  )
}
