// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { quoteMarkdown } from '../web/quote.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * Reply on a WebChat message quotes it into the composer (getloopscale/loopzero#74). On 2026-12-10,
 * with loopclaw 0.5.4, a message had copy, edit and retry, and no way to answer it in particular.
 */

let page: MountedWebchat | undefined
afterEach(async () => {
  await page?.unmount()
  page = undefined
})

const twoLineTurn = (): TurnRunner => (_message, emit) => {
  emit({ type: 'text_delta', content: 'first line\nsecond line' })
  return Promise.resolve({ ok: true })
}

const textarea = (): HTMLTextAreaElement => page!.container.querySelector('textarea')!

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function replyToTheAnswer(): Promise<void> {
  const reply = page!.container.querySelector<HTMLButtonElement>(
    '.claw-message-actions[data-from="assistant"] button[aria-label="Reply"]',
  )
  if (reply === null) throw new Error('the reply has no Reply action')
  await act(async () => reply.click())
}

async function answered(): Promise<void> {
  page = await mountWebchat({ turnFor: twoLineTurn })
  await page.send('hello')
  await vi.waitFor(() => expect(page!.container.textContent).toContain('second line'))
}

it('quotes a reply at the start of the composer without sending it', async () => {
  await answered()
  const posts = page!.posted.length

  await replyToTheAnswer()

  expect(textarea().value).toBe('> first line\n> second line\n\n')
  expect(page!.posted).toHaveLength(posts)
})

it('keeps what the owner had typed after the quote', async () => {
  await answered()
  await type('my question')

  await replyToTheAnswer()

  expect(textarea().value).toBe('> first line\n> second line\n\nmy question')
})

it('puts the cursor after the quote', async () => {
  await answered()

  await replyToTheAnswer()

  await vi.waitFor(() => expect(document.activeElement).toBe(textarea()))
  expect(textarea().selectionStart).toBe('> first line\n> second line\n\n'.length)
})

it('quotes a blank line inside a message and drops trailing blank space', () => {
  expect(quoteMarkdown('one\n\ntwo\n\n')).toBe('> one\n>\n> two\n\n')
})
