import { MessageSquare } from 'lucide-react'
import { type ReactNode } from 'react'
import { QuickActionChips } from 'loopzero-ui'

import { STARTERS, WELCOME_HEADLINE } from '../lib/constants'

const SUGGESTIONS = STARTERS.map(({ id, title }) => ({ id, label: title, icon: MessageSquare }))

/**
 * What a new chat shows: one line, the message box and a few things to try. The suggestions send
 * a real message, so choosing one starts the conversation.
 */
export function WelcomeScreen({
  composer,
  onStarter,
}: {
  /** The message box, placed in the middle of the screen while the chat is empty. */
  composer: ReactNode
  onStarter: (prompt: string) => void
}) {
  return (
    <div className="flex min-h-full w-full flex-col items-center justify-center py-8 max-md:px-4 md:px-6">
      <h2 className="mb-8 text-balance text-center font-normal text-[26px] tracking-tight">
        {WELCOME_HEADLINE}
      </h2>
      <div className="w-full max-w-[770px]">{composer}</div>
      <QuickActionChips
        variant="list"
        className="mt-6 w-full max-w-[770px]"
        actions={SUGGESTIONS}
        onSelect={(id) => {
          const starter = STARTERS.find((s) => s.id === id)
          if (starter) onStarter(starter.prompt)
        }}
      />
    </div>
  )
}
