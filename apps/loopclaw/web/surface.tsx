import type { ReactNode } from 'react'

/**
 * The one look every block of a page has: a bordered sheet as wide as the page, a heading strip,
 * and rows parted by a hairline. A page is a `PageHeader` and a stack of `Surface`s; a list is
 * `Rows` of `Row`; numbers are `Stats`. A state colours a dot and never a word, so the text keeps
 * its contrast.
 */
export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'destructive'

/** The dot that says a state. */
export function Dot({ tone = 'neutral', live = false }: { tone?: Tone; live?: boolean }) {
  return <span aria-hidden className="claw-dot" data-tone={tone} data-live={live || undefined} />
}

/** The top of a page: its name and one sentence about it. */
export function PageHeader({
  title,
  lede,
}: {
  readonly title: string
  readonly lede?: string
}) {
  return (
    <header className="claw-page-head">
      <h2>{title}</h2>
      {lede === undefined ? null : <p>{lede}</p>}
    </header>
  )
}

/** One block: its name, how many rows it has, and the rows. `label` names it when it has no title. */
export function Surface({
  title,
  label,
  count,
  children,
}: {
  readonly title?: string
  readonly label?: string
  readonly count?: number
  readonly children: ReactNode
}) {
  return (
    <section className="claw-surface" aria-label={title ?? label}>
      {title === undefined ? null : (
        <div className="claw-surface-heading">
          <h3>{title}</h3>
          {count === undefined ? null : <span className="claw-count">{count}</span>}
        </div>
      )}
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

/** A few numbers side by side in one block, each under its name. */
export function Stats({
  items,
}: {
  readonly items: readonly { readonly label: string; readonly value: ReactNode }[]
}) {
  return (
    <dl className="claw-stats">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}
