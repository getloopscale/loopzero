const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

/** The hour for something from today, the date for anything older. */
export function shortTime(iso: string | undefined, now: Date = new Date()): string | undefined {
  if (iso === undefined) return undefined
  const date = new Date(iso)
  return date.toDateString() === now.toDateString() ? time.format(date) : day.format(date)
}
