import { ChatComposer } from 'loopzero-ui'

/**
 * The message box. It starts as one line, grows with the text up to eight lines or 40% of the
 * window and then scrolls, sends on Enter (Shift and Enter adds a line) and turns its round
 * button into Stop while a reply is arriving. Next to the button it names `model`, the model the
 * server reported for the latest reply (`shared/model-label.ts`), once there is one.
 *
 * Presentational: the parent owns the value and the handlers.
 */
export function Composer({
  value,
  onValueChange,
  onSubmit,
  running,
  onStop,
  model,
  autoFocus = false,
}: {
  value: string
  onValueChange: (value: string) => void
  onSubmit: (value: string) => void
  running: boolean
  onStop: () => void
  model?: string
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
        model === undefined ? undefined : (
          <span className="truncate font-mono text-muted-foreground text-xs max-md:hidden">
            {model}
          </span>
        )
      }
      textareaProps={{ autoFocus }}
    />
  )
}
