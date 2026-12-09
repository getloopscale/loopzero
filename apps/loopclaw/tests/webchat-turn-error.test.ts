// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * A turn that fails at the model provider is shown in the thread (getloopscale/loopzero#48). On
 * 2026-12-09 a 402 (no credit) and a 401 (invalid key) left the owner's message alone on screen: the
 * composer freed up and the reason existed only in the server log. The messages below are the ones
 * that log recorded.
 */

const PAYMENT =
  'openrouter API error: quota_exceeded (HTTP 402): This request requires more credits, or fewer max_tokens.'
const AUTH = 'openrouter API error: auth_failed (HTTP 401): User not found.'

/** A runner that streams the provider's error, as the session agent does when the provider refuses. */
const streamsError =
  (message: string): TurnRunner =>
  (_message, emit) => {
    emit({ type: 'error', code: 'AGENT_ERROR', message, retryable: false } as never)
    return Promise.resolve({ ok: false, code: 'turn_failed', reason: message })
  }

/** A runner that fails without streaming anything, so the framework closes the turn with its own error. */
const rejects =
  (message: string): TurnRunner =>
  () =>
    Promise.reject(new Error(message))

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
})

/** The alert the thread shows for a failed turn, once it is there. */
async function alertText(): Promise<string> {
  return vi.waitFor(() => {
    const alert = page!.container.querySelector('main [role="alert"]')
    if (alert === null) throw new Error('no alert in the thread yet')
    return alert.textContent ?? ''
  })
}

describe('a failed turn in the WebChat', () => {
  it('says the balance ran out when the provider answers 402', async () => {
    page = await mountWebchat({ turnFor: () => streamsError(PAYMENT) })

    await page.send('hello')

    expect(await alertText()).toMatch(/no credit/i)
  })

  it('names the key when the provider answers 401', async () => {
    page = await mountWebchat({ turnFor: () => streamsError(AUTH) })

    await page.send('hello')

    expect(await alertText()).toContain('OPENROUTER_API_KEY')
  })

  it('names the key when the runner fails without streaming an error', async () => {
    page = await mountWebchat({ turnFor: () => rejects(AUTH) })

    await page.send('hello')

    expect(await alertText()).toContain('OPENROUTER_API_KEY')
  })

  it('points to the server log for a failure it cannot name', async () => {
    page = await mountWebchat({ turnFor: () => rejects('ECONNRESET at /srv/internal/host-7') })

    await page.send('hello')

    expect(await alertText()).toMatch(/log/i)
  })

  it('keeps the provider text and any path out of the page', async () => {
    page = await mountWebchat({ turnFor: () => rejects('ECONNRESET at /srv/internal/host-7') })

    await page.send('hello')

    const shown = await alertText()
    expect(shown).not.toContain('/srv/internal')
    expect(shown).not.toContain('ECONNRESET')
  })

  it('clears the alert when the next turn starts', async () => {
    let fail = true
    page = await mountWebchat({
      turnFor: () => (message, emit) => {
        if (fail) return streamsError(PAYMENT)(message, emit)
        emit({ type: 'text_delta', content: `answer to ${message}` })
        return Promise.resolve({ ok: true })
      },
    })
    await page.send('first')
    await alertText()

    fail = false
    await act(async () => page!.send('second'))

    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer to second'))
    expect(page.container.querySelector('main [role="alert"]')).toBeNull()
  })
})
