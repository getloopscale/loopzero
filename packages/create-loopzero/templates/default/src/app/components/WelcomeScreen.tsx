import { type ReactNode } from 'react'

import { STARTERS, WELCOME_HEADLINE } from '../lib/constants'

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
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-6 py-8 max-md:px-4 md:px-6">
      <h2 className="text-balance text-center font-semibold tracking-tight max-md:text-2xl md:text-3xl">
        {WELCOME_HEADLINE}
      </h2>
      {composer}
      <ul className="grid gap-2 sm:grid-cols-2">
        {STARTERS.map(({ id, title, prompt, icon: Icon }) => (
          <li key={id}>
            <button
              type="button"
              onClick={() => onStarter(prompt)}
              className="flex h-full min-h-11 w-full items-start gap-3 rounded-xl border border-border/60 px-4 py-3 text-left transition-colors hover:border-border hover:bg-muted/50"
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium text-sm">{title}</span>
                <span className="line-clamp-2 text-muted-foreground text-sm leading-snug">
                  {prompt}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
