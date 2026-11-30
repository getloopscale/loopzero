/**
 * The corner the overlay starts in, as set in `loopzero.config.ts`.
 *
 * NEVER use dangerouslySetInnerHTML in any devtools component. See plan EC-20.
 */
import type { DevtoolsPosition } from '../shared.js'

/** The src of the script tag the Vite plugin injects (`vite-plugin/inject-devtools.ts`). */
const DEVTOOLS_SCRIPT = 'script[src="/@loopzero/devtools/entry.js"]'

const POSITIONS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right'])

function isPosition(value: string | null): value is DevtoolsPosition {
  return value !== null && POSITIONS.has(value)
}

/**
 * The position set by `devtools.position` in `loopzero.config.ts`, or nothing when the config
 * sets none.
 *
 * The config is read on the server and the overlay runs in the page, so the Vite plugin writes the
 * value on the script tag it injects and this reads it back. It is the overlay's starting point
 * only: a position the developer picked in the settings tab is stored in the browser and wins.
 */
export function configuredPosition(doc: Pick<Document, 'querySelector'>): {
  position?: DevtoolsPosition
} {
  const value = doc.querySelector(DEVTOOLS_SCRIPT)?.getAttribute('data-position') ?? null
  return isPosition(value) ? { position: value } : {}
}
