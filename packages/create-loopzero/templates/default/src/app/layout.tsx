import 'loopzero-ui/styles.css'
import './app.css'

import { useEffect, useState } from 'react'
import { Outlet } from 'react-router'

import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { ConversationsProvider } from './hooks/use-conversations'

/** Tailwind's `md` breakpoint. Below it the conversation list is a drawer, not a column. */
const WIDE_SCREEN = '(min-width: 768px)'

/**
 * App shell (the root layout): the conversation list on the left, a slim bar on top and the routed
 * page under it. Everything shown works. A scaffold is an honest starting point, so there is no
 * fake cost meter, no fake token counter and no button that does nothing.
 *
 * The list has two switches because it is two things. On a wide screen it is a column the user may
 * collapse (`collapsed`). On a phone it is a drawer over the page (`drawerOpen`), closed by
 * default. CSS picks which one applies, so the server and the browser render the same markup.
 */
export default function RootLayout() {
  const [collapsed, setCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)

  // Escape closes the drawer, as it closes any overlay.
  useEffect(() => {
    if (!drawerOpen) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])

  function openSidebar() {
    if (window.matchMedia(WIDE_SCREEN).matches) setCollapsed(false)
    else setDrawerOpen(true)
  }

  function closeSidebar() {
    if (window.matchMedia(WIDE_SCREEN).matches) setCollapsed(true)
    else setDrawerOpen(false)
  }

  return (
    <ConversationsProvider>
      <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
        <Sidebar collapsed={collapsed} drawerOpen={drawerOpen} onClose={closeSidebar} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar sidebarShowing={!collapsed} onOpenSidebar={openSidebar} />
          {/*
            `<main>` SCROLLS. The shell pins itself to the viewport (`h-dvh`), so the document never
            scrolls and something inside has to. The default is here, where an ordinary page gets
            it for free. It used to be `overflow-hidden`, which is right for the chat and wrong for
            every other page: content below the fold was unreachable, with nothing to explain it
            (getloopscale/loopzero#484). A page with the unusual requirement declares it.

            `min-h-0` is the non-obvious half. This is a flex child, and a flex child defaults to
            `min-height: auto`: it refuses to shrink below its content, so `overflow-y-auto` alone
            does nothing. Whatever you scroll, it needs both.

            `data-loopzero-scroll` marks this as a scroll container, so its offset is restored on
            back navigation (getloopscale/loopzero#421). Browsers and react-router only restore the
            DOCUMENT, which here never scrolls, so without the marker there is nothing to restore.
            The value is the id: add the attribute to any other element you scroll, with a
            different value.
          */}
          <main data-loopzero-scroll="main" className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
        </div>
      </div>
    </ConversationsProvider>
  )
}
