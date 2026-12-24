import { Button } from 'loopzero-ui'
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'

/** The bar above the open bot or the gallery. On a phone it also leads back to the team. */
export function ScreenHeader({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <header className="flex min-h-16 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-border/40 border-b px-4 py-2 md:px-6">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Back to the team"
        className="max-md:size-11! md:hidden!"
        onClick={onBack}
      >
        <ArrowLeft />
      </Button>
      {children}
    </header>
  )
}
