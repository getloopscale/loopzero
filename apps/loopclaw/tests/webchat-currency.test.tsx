// @vitest-environment happy-dom
/**
 * A cost reads the same in a reply and on the usage page (#58). On 2026-12-10 the usage page of a
 * Portuguese WebChat wrote "$0.0008" while the reply above it wrote "US$ 0,00432".
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nProvider } from 'loopzero-ui'
import { afterEach, expect, it, vi } from 'vitest'

import { useUsd } from '../web/currency.js'
import { OperatorPage } from '../web/operator-pages.js'
import { WEBCHAT_MESSAGES } from '../web/messages.js'

const roots: (() => void)[] = []
afterEach(() => {
  for (const unmount of roots.splice(0)) unmount()
  vi.unstubAllGlobals()
})

function Cost({ amount }: { readonly amount: number }) {
  return createElement('span', null, useUsd()(amount))
}

async function render(locale: string, amount: number): Promise<string> {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(() => root.unmount())
  await act(async () =>
    root.render(
      createElement(I18nProvider, { locale, catalogues: WEBCHAT_MESSAGES }, createElement(Cost, { amount })),
    ),
  )
  return (container.textContent ?? '').replace(/\u00a0/g, ' ')
}

it('writes a cost in Portuguese money', async () => {
  expect(await render('pt-BR', 0.0008)).toBe('US$ 0,0008')
})

it('writes a cost in English money', async () => {
  expect(await render('en', 0.0008)).toBe('$0.0008')
})

it('writes the usage page costs in Portuguese money', async () => {
  const group = { turns: 1, inputTokens: 129, outputTokens: 39, costUsd: 0.0008, unpricedTurns: 0 }
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      payload: {
        since: 0,
        totals: group,
        bySurface: [{ key: 'webchat', ...group }],
        byModel: [{ key: 'openrouter/anthropic/claude-sonnet-5.5', ...group }],
      },
    }),
  )
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(() => root.unmount())

  await act(async () =>
    root.render(
      createElement(
        I18nProvider,
        { locale: 'pt-BR', catalogues: WEBCHAT_MESSAGES },
        createElement(OperatorPage, { view: 'usage', token: 'control-token', onRefused: () => undefined }),
      ),
    ),
  )

  await vi.waitFor(() => expect(container.textContent).toContain('webchat'))
  const text = (container.textContent ?? '').replace(/\u00a0/g, ' ')
  expect(text).toContain('US$ 0,0008')
  expect(text).not.toContain('$0.0008')
})
