// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * Each WebChat reply shows what it took and what it cost, and the chat its total
 * (getloopscale/loopzero#57). On 2026-12-09 OpenClaw showed time, tokens and cost under every reply
 * and LoopClaw showed none of them.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
})

/** A turn that answers and reports the usage the boundary runner records for a priced turn. */
const pricedTurn =
  (costUsd: number | undefined, inputTokens = 129, outputTokens = 156): TurnRunner =>
  (message, emit) => {
    emit({ type: 'text_delta', content: `answer to ${message}` })
    emit({ type: 'done', result: '', durationMs: 2400 } as never)
    return Promise.resolve({
      ok: true,
      usage: {
        model: 'openrouter/anthropic/claude-sonnet-5.5',
        inputTokens,
        outputTokens,
        ...(costUsd === undefined ? { costUnpriced: true } : { costUsd }),
      },
    })
  }

const footers = (): string[] =>
  [...page!.container.querySelectorAll('.claw-turn-usage')].map((node) => node.textContent ?? '')

describe('the usage under each WebChat reply', () => {
  it('shows the tokens, the time and the cost of a priced reply', async () => {
    page = await mountWebchat({ turnFor: () => pricedTurn(0.0123) })

    await page.send('hello')

    await vi.waitFor(() => expect(footers()).toHaveLength(1))
    expect(footers()[0]).toContain('285')
    expect(footers()[0]).toContain('2.4 s')
    expect(footers()[0]).toContain('$0.0123')
  })

  it('shows the tokens of an unpriced reply without inventing a cost', async () => {
    page = await mountWebchat({ turnFor: () => pricedTurn(undefined) })

    await page.send('hello')

    await vi.waitFor(() => expect(footers()).toHaveLength(1))
    expect(footers()[0]).toContain('285')
    expect(footers()[0]).not.toContain('$')
  })

  it('totals the chat across its replies', async () => {
    page = await mountWebchat({ turnFor: () => pricedTurn(0.01, 100, 100) })

    await page.send('first')
    await vi.waitFor(() => expect(footers()).toHaveLength(1))
    await page.send('second')
    await vi.waitFor(() => expect(footers()).toHaveLength(2))

    const total = page.container.querySelector('.claw-chat-total')?.textContent ?? ''
    expect(total).toContain('400')
    expect(total).toContain('$0.02')
  })
})
