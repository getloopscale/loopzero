import { type ToolUIPart } from 'loopzero-ui'
import { AlertCircle, Check, ChevronRight, Loader2 } from 'lucide-react'

/**
 * One line for one tool call: what the agent did, and whether it worked. The input and the result
 * are behind the line, for whoever wants to check them.
 *
 * A reply is for the person reading it. The raw output of a tool is for the agent, so it stays
 * folded and the agent's own words carry the answer.
 */
export function ToolActivity({ part }: { part: ToolUIPart }) {
  const name = toolName(part)
  const failed = part.state === 'output-error' || part.state === 'output-denied'
  const finished = failed || part.state === 'output-available'
  const waiting = part.state === 'approval-requested'

  let status = `Using ${name}`
  if (part.state === 'output-available') status = `Used ${name}`
  else if (part.state === 'output-error') status = `${name} did not work`
  else if (part.state === 'output-denied') status = `${name} was not allowed`
  else if (waiting) status = `${name} is waiting for your approval`

  return (
    <details className="group/tool my-1 text-sm">
      <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-lg text-muted-foreground transition-colors hover:text-foreground max-md:min-h-11 md:min-h-8 [&::-webkit-details-marker]:hidden">
        {failed ? (
          <AlertCircle className="size-4 shrink-0" aria-hidden />
        ) : finished ? (
          <Check className="size-4 shrink-0" aria-hidden />
        ) : (
          <Loader2
            className={`size-4 shrink-0 ${waiting ? '' : 'animate-spin motion-reduce:animate-none'}`}
            aria-hidden
          />
        )}
        <span>{status}</span>
        <ChevronRight
          className="size-3.5 shrink-0 transition-transform group-open/tool:rotate-90"
          aria-hidden
        />
      </summary>
      <dl className="mt-1 mb-2 grid gap-2 rounded-lg border border-border/60 p-3 text-xs">
        <Detail term="Sent" value={part.input} />
        {part.state === 'output-available' && <Detail term="Returned" value={part.output} />}
        {part.errorText !== undefined && <Detail term="Error" value={part.errorText} />}
      </dl>
    </details>
  )
}

function Detail({ term, value }: { term: string; value: unknown }) {
  return (
    <div className="grid gap-1">
      <dt className="font-medium text-muted-foreground">{term}</dt>
      <dd className="overflow-x-auto">
        <pre className="whitespace-pre-wrap break-words font-mono">{format(value)}</pre>
      </dd>
    </div>
  )
}

/** `tool-current_time` becomes `current time`. A dynamic tool carries its name in `toolName`. */
function toolName(part: ToolUIPart): string {
  const raw = part.type === 'dynamic-tool' ? (part.toolName ?? 'a tool') : part.type.slice(5)
  return raw.replace(/[_-]+/g, ' ')
}

function format(value: unknown): string {
  if (value === undefined) return 'Nothing'
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}
