import { ThemeSwitcher } from 'loopzero-ui'
import { Button } from 'loopzero-ui'
import { Link } from 'loopzero/client'
import { Info, PanelLeftClose, SquarePen, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router'

import { AGENT } from '../../shared/agent'
import { useConversations } from '../hooks/use-conversations'

/**
 * The left column: the product name, `New chat`, the saved conversations and the app's own links.
 *
 * On a wide screen it sits beside the chat and can be collapsed. On a phone it is a drawer over the
 * chat, closed until the top bar's button opens it. `layout.tsx` owns both switches and passes them
 * in, so this component only draws.
 *
 * About the class names: a size or a visibility that differs by screen is written as two variants
 * that never apply together (`max-md:flex` with `md:hidden`), not as a base class plus an override
 * (`flex md:hidden`). The component library's stylesheet is loaded after the app's utilities, so its
 * base `.flex` would win over the app's `md:hidden`. On a library `<Button>`, which brings its own
 * base size, the override carries `!`.
 */
export function Sidebar({
  collapsed,
  drawerOpen,
  onClose,
}: {
  /** Wide screens: the column is hidden. */
  collapsed: boolean
  /** Phones: the drawer is showing. */
  drawerOpen: boolean
  /** Hide the column or the drawer, whichever is showing. */
  onClose: () => void
}) {
  const {
    conversations,
    activeId,
    historyIsKept,
    startNewChat,
    openConversation,
    deleteConversation,
  } = useConversations()
  const navigate = useNavigate()

  /** The chat lives at `/`. From another page, picking a conversation goes back to it. */
  function showChat() {
    void navigate('/')
    if (drawerOpen) onClose()
  }

  return (
    <>
      {/* Phones only: the dimmed page behind the drawer. Touching it closes the drawer. */}
      <button
        type="button"
        aria-label="Close the menu"
        tabIndex={drawerOpen ? 0 : -1}
        onClick={onClose}
        className={`fixed inset-0 z-30 bg-background/70 transition-opacity md:hidden ${
          drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />
      <aside
        aria-label="Conversations"
        className={`w-72 flex-col border-border/60 border-r bg-card max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:flex max-md:max-w-[85vw] max-md:transition-transform max-md:duration-200 motion-reduce:transition-none ${
          drawerOpen ? '' : 'max-md:invisible max-md:-translate-x-full'
        } ${collapsed ? 'md:hidden' : 'md:flex'}`}
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
          <span className="truncate px-2 font-semibold text-sm tracking-tight">{AGENT.name}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close the menu"
            title="Close the menu"
            className="max-md:size-11!"
          >
            <PanelLeftClose className="size-4" aria-hidden />
          </Button>
        </div>

        <div className="px-3 pb-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              startNewChat()
              showChat()
            }}
            className="w-full justify-start gap-2 max-md:h-11!"
          >
            <SquarePen className="size-4" aria-hidden />
            New chat
          </Button>
        </div>

        <nav aria-label="Recent conversations" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {conversations.length === 0 ? (
            <p className="px-2 py-2 text-muted-foreground text-sm leading-relaxed">
              Your conversations will be listed here.
            </p>
          ) : (
            <>
              <h2 className="px-2 pt-1 pb-2 font-medium text-muted-foreground text-xs">Recent</h2>
              <ul className="flex flex-col gap-0.5">
                {conversations.map((conversation) => {
                  const isActive = conversation.id === activeId
                  return (
                    <li key={conversation.id} className="group relative">
                      <button
                        type="button"
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => {
                          openConversation(conversation.id)
                          showChat()
                        }}
                        className={`flex w-full items-center rounded-lg py-2 pr-11 pl-2 text-left text-sm transition-colors max-md:min-h-11 md:min-h-9 ${
                          isActive
                            ? 'bg-muted text-foreground'
                            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                        }`}
                      >
                        <span className="truncate">{conversation.title}</span>
                      </button>
                      <Button
                        variant="ghost"
                        size="icon"
                        type="button"
                        aria-label={`Delete the conversation "${conversation.title}"`}
                        title="Delete"
                        onClick={() => deleteConversation(conversation.id)}
                        className="absolute! inset-y-0 right-0 my-auto text-muted-foreground! hover:text-foreground! max-md:size-11! md:opacity-0 md:focus-visible:opacity-100 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {!historyIsKept && (
            <p role="status" className="mt-3 px-2 text-muted-foreground text-xs leading-relaxed">
              This browser is not saving conversations, so they will be gone when you close the
              page.
            </p>
          )}
        </nav>

        <div className="flex items-center justify-between gap-2 border-border/60 border-t px-3 py-3">
          <Link
            to="/about"
            prefetch="intent"
            onClick={() => {
              if (drawerOpen) onClose()
            }}
            className="inline-flex items-center gap-2 rounded-lg px-2 text-muted-foreground text-sm transition-colors hover:text-foreground max-md:min-h-11 md:min-h-9"
          >
            <Info className="size-4" aria-hidden />
            About
          </Link>
          <ThemeSwitcher />
        </div>
      </aside>
    </>
  )
}
