import { ChatComposer } from 'loopzero-ui'

/**
 * The message box. It grows with the text up to a limit and then scrolls, sends on Enter (Shift
 * and Enter adds a line) and turns its button into Stop while a reply is arriving.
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
      value={value}
      onValueChange={onValueChange}
      onSubmit={onSubmit}
      running={running}
      onStop={onStop}
      placeholder="Ask anything"
      textareaLabel="Message"
      leadingActions={
        <span className="px-1 text-muted-foreground text-xs max-md:hidden">
          <kbd className="font-sans">Enter</kbd> to send
        </span>
      }
      textareaProps={{
        autoFocus,
        // `field-sizing: content` lets the box follow its text. A browser without it keeps the
        // two-row box and scrolls inside, which still works.
        className: '[field-sizing:content] max-h-48 min-h-[3.25rem] overflow-y-auto',
      }}
      className="shadow-none focus-within:shadow-none"
    />
  )
}
