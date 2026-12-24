import '@fontsource-variable/hanken-grotesk'
import 'loopzero-ui/styles.css'
import './app.css'

import { Outlet } from 'react-router'

/** The frame around every page: the full window, which never scrolls. Each page scrolls inside. */
export default function RootLayout() {
  return (
    <div className="h-dvh w-full overflow-hidden bg-background text-foreground">
      <Outlet />
    </div>
  )
}
