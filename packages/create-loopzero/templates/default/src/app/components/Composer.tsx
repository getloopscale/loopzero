import { ChatComposer } from 'loopzero-ui'

import { MODEL_NAME } from '../lib/constants'

/**
 * The message box. It starts as one line, grows with the text up to eight lines or 40% of the
 * window and then scrolls, sends on Enter (Shift and Enter adds a line) and turns its round
 * button into Stop while a reply is arriving. The model that answers is named next to the button.
 *
 * Presentational: the parent owns the value and the handlers.
 */
export function Composer({
  value,
  onValueChange,
  onSubmit,
  running,
  onStop,
  autoFocus = false,
}: {
  value: string
  onValueChange: (value: string) => void
  onSubmit: (value: string) => void
  running: boolean
  onStop: () => void
  autoFocus?: boolean
}) {
  return (
    <ChatComposer
      variant="compact"
      value={value}
      onValueChange={onValueChange}
      onSubmit={onSubmit}
      running={running}
      onStop={onStop}
      placeholder="Ask anything"
      textareaLabel="Message"
      trailingActions={
        <span className="truncate font-mono text-muted-foreground text-xs max-md:hidden">
          {MODEL_NAME}
        </span>
      }
      textareaProps={{ autoFocus }}
    />
  )
}
