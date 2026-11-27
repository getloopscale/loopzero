import type { ReactNode } from 'react'

/**
 * The one look every block beside the chat has: a bordered sheet, a heading strip and rows parted
 * by a hairline. A state colours a dot and never a word, so the text keeps its contrast.
 */
export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'destructive'

/** The dot that says a state. */
export function Dot({ tone = 'neutral', live = false }: { tone?: Tone; live?: boolean }) {
  return <span aria-hidden className="claw-dot" data-tone={tone} data-live={live || undefined} />
}

/** One block: its name, how many rows it has, and the rows. */
export function Surface({
  title,
  count,
  action,
  children,
}: {
  readonly title: string
  readonly count?: number
  readonly action?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section className="claw-surface" aria-label={title}>
      <div className="claw-surface-heading">
        <h2>{title}</h2>
        {count === undefined ? null : <span className="claw-count">{count}</span>}
        {action === undefined ? null : <span className="claw-surface-action">{action}</span>}
      </div>
      {children}
    </section>
  )
}

/** The rows of a block. */
export function Rows({ children }: { readonly children: ReactNode }) {
  return <ul className="claw-rows">{children}</ul>
}

/** One row: what starts it, a title with a line in the mono face under it, and what ends it. */
export function Row({
  lead,
  title,
  meta,
  trail,
}: {
  readonly lead?: ReactNode
  readonly title: ReactNode
  readonly meta?: ReactNode
  readonly trail?: ReactNode
}) {
  return (
    <li className="claw-row">
      {lead}
      <span className="claw-row-body">
        <span className="claw-row-title">{title}</span>
        {meta === undefined ? null : <span className="claw-row-meta">{meta}</span>}
      </span>
      {trail === undefined ? null : <span className="claw-row-trail">{trail}</span>}
    </li>
  )
}

/** What a block says when it has no row. */
export function Quiet({ children }: { readonly children: ReactNode }) {
  return <p className="claw-quiet">{children}</p>
}
