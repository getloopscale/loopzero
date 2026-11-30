import { describe, expect, it } from 'vitest'

import { configuredPosition } from '../../packages/loopzero/src/devtools/state/configured-position.js'
import {
  DEVTOOLS_VIRTUAL_ID,
  injectDevtoolsScript,
} from '../../packages/loopzero/src/vite-plugin/inject-devtools.js'

const PAGE = '<html><head><title>app</title></head><body></body></html>'

/** The part of a document `configuredPosition` reads: the injected script tag's attribute. */
function documentWith(position: string | null) {
  return {
    querySelector: (selector: string) =>
      selector.includes(DEVTOOLS_VIRTUAL_ID)
        ? { getAttribute: (name: string) => (name === 'data-position' ? position : null) }
        : null,
  }
}

describe('devtools.position in loopzero.config.ts', () => {
  it('is written on the injected script tag', () => {
    const { html } = injectDevtoolsScript(PAGE, { isDev: true, position: 'top-right' })
    expect(html).toContain(`src="${DEVTOOLS_VIRTUAL_ID}" data-position="top-right"`)
  })

  it('adds no attribute when the config sets no position', () => {
    const { html } = injectDevtoolsScript(PAGE, { isDev: true })
    expect(html).toContain(`src="${DEVTOOLS_VIRTUAL_ID}"></script>`)
  })

  it('is read back by the overlay as its starting position', () => {
    expect(configuredPosition(documentWith('top-right'))).toEqual({ position: 'top-right' })
  })

  it('is ignored when the tag carries none or an unknown value', () => {
    expect(configuredPosition(documentWith(null))).toEqual({})
    expect(configuredPosition(documentWith('middle'))).toEqual({})
    expect(configuredPosition({ querySelector: () => null })).toEqual({})
  })
})
