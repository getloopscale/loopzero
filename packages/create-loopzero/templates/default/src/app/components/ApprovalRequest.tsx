import { Button } from '@getloopscale/ui'

/**
 * The agent stopped before a tool that needs a yes (`.approval(...)` in `agents/chat.ts`). This
 * shows the question and what would be sent, and waits. Nothing runs until the person answers.
 */
export function ApprovalRequest({
  question,
  input,
  onDecision,
}: {
  question: string
  input: unknown
  onDecision: (approved: boolean) => void
}) {
  return (
    <section
      aria-label="Approval needed"
      className="mb-3 rounded-2xl border border-border bg-card p-4"
    >
      <p className="font-medium text-sm">{question}</p>
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-mono text-xs">
        {typeof input === 'string' ? input : JSON.stringify(input, null, 2)}
      </pre>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" onClick={() => onDecision(true)} className="max-md:h-11!">
          Approve
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => onDecision(false)}
          className="max-md:h-11!"
        >
          Deny
        </Button>
      </div>
    </section>
  )
}
