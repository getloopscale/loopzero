// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * Added in getloopscale/loopzero#61: copy, retry and edit on the WebChat's messages. On 2026-12-09
 * no message had an action; OpenClaw offered copy as Markdown, rewind and reply on each.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
})

/** Answers each turn with its number, so a retried reply is told apart from the one it replaced. */
function countingTurn(): () => TurnRunner {
  let count = 0
  return () => (_message, emit) => {
    count += 1
    emit({ type: 'text_delta', content: `**answer ${String(count)}**` })
    return Promise.resolve({ ok: true })
  }
}

const text = (): string => page!.container.textContent ?? ''
const buttons = (label: string): HTMLButtonElement[] =>
  [...page!.container.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label') === label)

async function twoExchanges(): Promise<void> {
  page = await mountWebchat({ turnFor: countingTurn() })
  await page.send('first')
  await vi.waitFor(() => expect(text()).toContain('answer 1'))
  await page.send('second')
  await vi.waitFor(() => expect(text()).toContain('answer 2'))
}

describe('the actions on WebChat messages', () => {
  it('copies a reply as its Markdown source', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    page = await mountWebchat({
      turnFor: countingTurn(),
      beforeImport: () => vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } }),
    })
    await page.send('hello')
    await vi.waitFor(() => expect(text()).toContain('answer 1'))

    const onReply = page.container.querySelector<HTMLButtonElement>('.claw-message-actions[data-from="assistant"] button[aria-label="Copy"]')!
    await act(async () => onReply.click())

    expect(writeText).toHaveBeenCalledWith('**answer 1**')
  })

  it('offers retry on the last reply only', async () => {
    await twoExchanges()

    expect(buttons('Retry')).toHaveLength(1)
  })

  it('retries the last reply: the chat goes back before the last message and sends it again', async () => {
    await twoExchanges()

    await act(async () => buttons('Retry')[0]!.click())

    await vi.waitFor(() => expect(text()).toContain('answer 3'))
    expect(page!.rewinds.map((r) => r.beforeUserTurn)).toEqual([2])
    expect(text()).not.toContain('answer 2')
    expect(text()).toContain('answer 1')
    expect(page!.posted.at(-1)).toMatchObject({ message: 'second' })
  })

  it('edits an earlier message: the chat goes back before it and the composer holds its text', async () => {
    await twoExchanges()

    await act(async () => buttons('Edit')[0]!.click())

    await vi.waitFor(() => expect(page!.rewinds.map((r) => r.beforeUserTurn)).toEqual([1]))
    await vi.waitFor(() => expect(page!.container.querySelector('textarea')!.value).toBe('first'))
    expect(text()).not.toContain('answer 1')
  })

  it('keeps the conversation and says so when the server refuses the rewind', async () => {
    page = await mountWebchat({
      turnFor: countingTurn(),
      rewind: () => Promise.reject(new Error('refused')),
    })
    await page.send('first')
    await vi.waitFor(() => expect(text()).toContain('answer 1'))

    await act(async () => buttons('Retry')[0]!.click())

    await vi.waitFor(() => expect(page!.container.querySelector('[role="alert"]')).not.toBeNull())
    expect(text()).toContain('answer 1')
  })
})
