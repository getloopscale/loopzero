// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { WEBCHAT_MESSAGES } from '../web/messages.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The WebChat in Brazilian Portuguese, picked from the browser's languages (getloopscale/loopzero#58).
 * On 2026-12-09 the page offered English and Swedish only and opened in English whatever the browser
 * asked for; OpenClaw opened in Portuguese on the same browser.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  vi.unstubAllGlobals()
})

function browserLanguages(languages: readonly string[]): void {
  vi.stubGlobal('navigator', { ...navigator, languages, language: languages[0] })
}

describe('the WebChat language', () => {
  it('has every English label in Brazilian Portuguese', () => {
    const missing = Object.keys(WEBCHAT_MESSAGES.en!).filter((key) => WEBCHAT_MESSAGES['pt-BR']?.[key] === undefined)

    expect(missing).toEqual([])
  })

  it('carries the same placeholders as the English label', () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()
    const drift = Object.entries(WEBCHAT_MESSAGES.en!).filter(
      ([key, text]) => placeholders(WEBCHAT_MESSAGES['pt-BR']?.[key] ?? '').join() !== placeholders(text).join(),
    )

    expect(drift.map(([key]) => key)).toEqual([])
  })

  it('opens in Portuguese for a browser that asks for pt-BR', async () => {
    browserLanguages(['pt-BR', 'en'])

    page = await mountWebchat()

    expect(page.container.textContent).toContain('Nova conversa')
  })

  it('opens in Portuguese for a browser that asks for another Portuguese', async () => {
    browserLanguages(['pt-PT'])

    page = await mountWebchat()

    expect(page.container.textContent).toContain('Nova conversa')
  })

  it('opens in Swedish for a browser that asks for sv-SE', async () => {
    browserLanguages(['sv-SE'])

    page = await mountWebchat()

    expect(page.container.textContent).toContain('Ny chatt')
  })

  it('opens in English for a language it does not have', async () => {
    browserLanguages(['ja-JP'])

    page = await mountWebchat()

    expect(page.container.textContent).toContain('New chat')
  })

  it('names its language on the page for screen readers and translation tools', async () => {
    browserLanguages(['pt-BR'])

    page = await mountWebchat()

    expect(document.documentElement.lang).toBe('pt-BR')
  })

  it('keeps a language the owner chose over the browser', async () => {
    browserLanguages(['pt-BR'])
    page = await mountWebchat()
    const select = page.container.querySelector<HTMLSelectElement>('select:has(option[value="en"])')!

    await act(async () => {
      select.value = 'en'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.unmount({ keepStorage: true })
    browserLanguages(['pt-BR'])
    page = await mountWebchat()

    expect(page.container.textContent).toContain('New chat')
  })
})
