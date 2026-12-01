import { PortalError } from './errors.js'

/** An inclusive range of TCP ports; a single port has `from === to`. */
export interface PortRange {
  readonly from: number
  readonly to: number
}

const DIGITS = /^\d{1,5}$/

const isPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65535

/**
 * The loopback ports a portal may reach, from a list such as `5173, 3000-3010`: ports and inclusive
 * ranges separated by commas. A blank list, a port outside 1-65535 or a range written high to low is
 * refused with `invalid_option`, naming the item.
 */
export function parsePortAllowlist(spec: string): readonly PortRange[] {
  const items = spec
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  if (items.length === 0)
    throw new PortalError('invalid_option', 'the port allowlist names no port')
  return items.map((item) => {
    const bounds = item.split('-')
    const wellFormed = bounds.length <= 2 && bounds.every((bound) => DIGITS.test(bound))
    const from = Number(bounds[0])
    const to = Number(bounds.at(-1))
    if (!wellFormed || !isPort(from) || !isPort(to) || to < from)
      throw new PortalError(
        'invalid_option',
        `"${item.slice(0, 32)}" is not a port (1-65535) or a range such as 3000-3010`,
      )
    return { from, to }
  })
}

/** Whether `port` falls in one of `ranges`. */
export function portAllowed(ranges: readonly PortRange[], port: number): boolean {
  return ranges.some((range) => port >= range.from && port <= range.to)
}

/** `5173, 3000-3010` again, for a message or a tool description. */
export function describePortAllowlist(ranges: readonly PortRange[]): string {
  return ranges
    .map((range) => (range.from === range.to ? String(range.from) : `${range.from}-${range.to}`))
    .join(', ')
}
