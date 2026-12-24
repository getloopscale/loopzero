import type { ReactNode, Ref } from 'react'

/** The part of the screen that scrolls. It takes the focus, so the keyboard can scroll it. */
export function ScrollRegion({
  label,
  children,
  ref,
}: {
  label: string
  children: ReactNode
  ref?: Ref<HTMLElement>
}) {
  return (
    <section
      ref={ref}
      aria-label={label}
      tabIndex={0}
      className="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div className="mx-auto grid w-full max-w-3xl gap-8 px-4 py-6 md:px-6">{children}</div>
    </section>
  )
}
