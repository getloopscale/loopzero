// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { createWebchatRoutes } from '../src/webchat/routes.js'
import { type MountedWebchat, mountWebchat, WEBCHAT_TOKEN } from './support/webchat-page.js'

/**
 * The owner marks a WebChat reply good or bad (getloopscale/loopzero#75). On 2026-12-10, with
 * loopclaw 0.5.4, a reply had copy and retry only. The mark goes to the LoopClaw log, never to the model.
 */

let page: MountedWebchat | undefined
afterEach(async () => {
  await page?.unmount()
  page = undefined
})

const numberedTurn = (): (() => TurnRunner) => {
  let count = 0
  return () => (_message, emit) => {
    count += 1
    emit({ type: 'text_delta', content: `answer ${String(count)}` })
    return Promise.resolve({ ok: true })
  }
}

const mark = (label: 'Good reply' | 'Bad reply', at = 0): HTMLButtonElement => {
  const found = [
    ...page!.container.querySelectorAll<HTMLButtonElement>(
      `.claw-message-actions[data-from="assistant"] button[aria-label="${label}"]`,
    ),
  ][at]
  if (found === undefined) throw new Error(`reply ${String(at + 1)} has no "${label}"`)
  return found
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => button.click())
}

async function answeredTwice(): Promise<void> {
  page = await mountWebchat({ turnFor: numberedTurn() })
  await page.send('first')
  await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 1'))
  await page.send('second')
  await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 2'))
}

describe('marking a WebChat reply', () => {
  it('marks a reply bad and writes the mark to the log', async () => {
    await answeredTwice()

    await click(mark('Bad reply', 1))

    expect(mark('Bad reply', 1).getAttribute('aria-pressed')).toBe('true')
    expect(mark('Good reply', 1).getAttribute('aria-pressed')).toBe('false')
    await vi.waitFor(() =>
      expect(page!.logged.join('')).toMatch(/webchat: reply 2 of chat \S+ marked bad/),
    )
  })

  it('clears a mark on a second click', async () => {
    await answeredTwice()
    await click(mark('Good reply', 0))

    await click(mark('Good reply', 0))

    expect(mark('Good reply', 0).getAttribute('aria-pressed')).toBe('false')
    await vi.waitFor(() => expect(page!.logged.join('')).toMatch(/reply 1 of chat \S+ unmarked/))
  })

  it('keeps the mark while the chat goes on', async () => {
    page = await mountWebchat({ turnFor: numberedTurn() })
    await page.send('first')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 1'))
    await click(mark('Good reply', 0))

    await page.send('second')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 2'))

    expect(mark('Good reply', 0).getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps the mark after the owner opens another chat and comes back', async () => {
    page = await mountWebchat({ turnFor: numberedTurn() })
    await page.send('first')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 1'))
    await click(mark('Bad reply', 0))
    await click(page.button('New chat'))

    const back = [...page.container.querySelectorAll<HTMLButtonElement>('nav button')].find(
      (b) => b.textContent?.includes('first'),
    )!
    await click(back)

    await vi.waitFor(() => expect(mark('Bad reply', 0).getAttribute('aria-pressed')).toBe('true'))
  })

  it('says so when the mark does not reach the log', async () => {
    page = await mountWebchat({
      turnFor: numberedTurn(),
      routes: async (request) =>
        new URL(request.url).pathname === '/webchat/reaction' ? new Response(null, { status: 503 }) : undefined,
    })
    await page.send('first')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 1'))

    await click(mark('Good reply', 0))

    await vi.waitFor(() =>
      expect(page!.container.textContent).toContain('The mark did not reach the LoopClaw log.'),
    )
  })

  it('never sends the mark to the model', async () => {
    await answeredTwice()
    await click(mark('Bad reply', 0))

    await page!.send('third')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer 3'))

    // The ids are random hex, which can spell "bad".
    const posted = JSON.stringify(page!.posted).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>')
    expect(posted).toContain('"message":"third"')
    expect(posted).not.toMatch(/bad|reaction|mark/i)
  })
})

describe('POST /webchat/reaction', () => {
  const routes = (logged: string[]) =>
    createWebchatRoutes({
      token: WEBCHAT_TOKEN,
      assetsDir: '/unused',
      turnFor: () => () => Promise.resolve({ ok: true }),
      write: (line) => logged.push(line),
    })
  const post = (body: unknown, authorization = `Bearer ${WEBCHAT_TOKEN}`) =>
    new Request('http://127.0.0.1/webchat/reaction', {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('refuses a caller without the WebChat token', async () => {
    const logged: string[] = []

    const response = await routes(logged)(post({ sessionId: 'abc', reply: 1, mark: 'good' }, 'Bearer nope'))

    expect(response.status).toBe(401)
    expect(logged).toEqual([])
  })

  it.each([
    [{ sessionId: '../x', reply: 1, mark: 'good' }],
    [{ sessionId: 'abc', reply: 0, mark: 'good' }],
    [{ sessionId: 'abc', reply: 1, mark: 'great' }],
  ])('answers 400 to %j and logs nothing', async (body) => {
    const logged: string[] = []

    const response = await routes(logged)(post(body))

    expect(response.status).toBe(400)
    expect(logged).toEqual([])
  })
})
