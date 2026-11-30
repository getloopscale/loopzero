import { useEffect, useState } from 'react'
import { ChatMessageAction, ChatMessageActions } from 'loopzero-ui'
import { Check, Copy } from 'lucide-react'

/** How long the copy button shows that it worked. */
const COPIED_FEEDBACK_MS = 2000

/**
 * The row under a finished reply. It has one action, copy, because that is the one this scaffold
 * can do for real. Add yours here (a thumbs up that calls your API, a share link) next to it.
 */
export function MessageActions({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (state === 'idle') return
    const timer = window.setTimeout(() => setState('idle'), COPIED_FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [state])

  function copy() {
    // The clipboard needs a secure page and the user's permission. When the browser refuses, the
    // button says so and the reader can still select the text.
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    )
  }

  const label =
    state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy the reply'

  return (
    <ChatMessageActions className="-ml-2 mt-1">
      <ChatMessageAction
        onClick={copy}
        label={label}
        tooltip={label}
        className="text-muted-foreground hover:text-foreground max-md:size-11! md:size-8!"
      >
        {state === 'copied' ? (
          <Check className="size-4" aria-hidden />
        ) : (
          <Copy className="size-4" aria-hidden />
        )}
      </ChatMessageAction>
      <span role="status" className="text-muted-foreground text-xs">
        {state === 'idle' ? '' : label}
      </span>
    </ChatMessageActions>
  )
}
