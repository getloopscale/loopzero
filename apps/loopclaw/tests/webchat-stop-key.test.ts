// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * Esc stops a streaming reply, as OpenClaw's composer does (getloopscale/loopzero#73). On
 * 2026-12-10, with loopclaw 0.5.4, only the stop button did.
 */

let page: MountedWebchat | undefined
afterEach(async () => {
  await page?.unmount()
  page = undefined
})

/** A turn that streams one delta and then waits until the page stops it. */
const signals: AbortSignal[] = []
const slowTurn = (): TurnRunner => (_message, emit, signal) => {
  emit({ type: 'text_delta', content: 'thinking' })
  if (signal !== undefined) signals.push(signal)
  return new Promise((resolve) => {
    signal?.addEventListener('abort', () => resolve({ ok: true, cancelled: true }))
  })
}

async function pressEscape(target: EventTarget): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
}

const stopButton = (): Element | null => page!.container.querySelector('button[data-running]')

it('stops a streaming reply when Esc is pressed in the composer', async () => {
  signals.length = 0
  page = await mountWebchat({ turnFor: slowTurn })
  await page.send('write a long story')
  await vi.waitFor(() => expect(stopButton()).not.toBeNull())

  await pressEscape(page.container.querySelector('textarea')!)

  await vi.waitFor(() => expect(stopButton()).toBeNull())
  expect(signals.at(-1)?.aborted).toBe(true)
})

it('leaves the draft alone when Esc is pressed with no reply running', async () => {
  page = await mountWebchat()
  const textarea = page.container.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'draft')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await pressEscape(textarea)

  expect(page.container.querySelector('textarea')!.value).toBe('draft')
  expect(stopButton()).toBeNull()
})

it('leaves a streaming reply running when Esc closes a picker', async () => {
  signals.length = 0
  page = await mountWebchat({ turnFor: slowTurn })
  await page.send('write a long story')
  await vi.waitFor(() => expect(stopButton()).not.toBeNull())
  const picker = document.createElement('select')
  page.container.append(picker)

  await pressEscape(picker)

  expect(stopButton()).not.toBeNull()
  expect(signals.at(-1)?.aborted).toBe(false)
  await act(async () => stopButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
})
