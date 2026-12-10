// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnRunner } from '../src/control-plane/turn.js'
import { currentComposer } from '../src/webchat/composer.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The composer's controls on the page (getloopscale/loopzero#56): a file, a model and an effort go
 * out with the message, and the turn reads them. On 2026-12-09 the composer was a text box.
 */

let page: MountedWebchat | undefined
afterEach(async () => {
  await page?.unmount()
  page = undefined
})

const MODELS = ['openrouter/openai/gpt-4o-mini', 'openrouter/google/gemini-2.5-flash']

const overview = () => ({
  model: MODELS[0] ?? '',
  platforms: [],
  schedules: [],
  composer: {
    models: MODELS,
    efforts: ['off', 'low', 'high'],
    contextWindows: { [MODELS[0] ?? '']: 128000 },
    permissions: [],
    permission: 'ask',
  },
})

/** A turn that answers with what it read from the composer, and reports usage. */
const seen: unknown[] = []
const composerTurn = (): TurnRunner => (message, emit) => {
  seen.push(currentComposer())
  emit({ type: 'text_delta', content: `got ${message}` })
  emit({ type: 'done', result: '', durationMs: 900 } as never)
  return Promise.resolve({
    ok: true,
    usage: { model: MODELS[0] ?? '', inputTokens: 1200, outputTokens: 300, costUnpriced: true },
  })
}

function select(label: string): HTMLSelectElement {
  const found = page!.container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  if (found === null) throw new Error(`no select named ${label}`)
  return found
}

async function choose(label: string, value: string): Promise<void> {
  await act(async () => {
    const element = select(label)
    element.value = value
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function attach(name: string, type: string, text: string): Promise<void> {
  const input = page!.container.querySelector<HTMLInputElement>('input[type="file"]')!
  const file = new File([text], name, { type })
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(() =>
    expect(page!.container.querySelector('.claw-picked-file')?.textContent).toContain(name),
  )
}

describe('the composer on the page', () => {
  it('offers the configured models and the effort levels', async () => {
    page = await mountWebchat({ overview, models: MODELS, turnFor: composerTurn })

    await vi.waitFor(() => expect(select('Model').options).toHaveLength(2))
    expect([...select('Reasoning effort').options].map((option) => option.value)).toEqual([
      '',
      'off',
      'low',
      'high',
    ])
  })

  it('sends the picked model, the effort and an attached file with the message', async () => {
    page = await mountWebchat({ overview, models: MODELS, turnFor: composerTurn })
    await vi.waitFor(() => select('Model'))

    await choose('Model', MODELS[1] ?? '')
    await choose('Reasoning effort', 'high')
    await attach('notes.md', 'text/markdown', 'page-token-9c')
    await page.send('read this')

    await vi.waitFor(() => expect(page!.posted).toHaveLength(1))
    expect(page.posted[0]?.composer).toEqual({
      model: MODELS[1],
      effort: 'high',
      attachments: [{ name: 'notes.md', type: 'text/markdown', data: btoa('page-token-9c') }],
    })
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ model: MODELS[1], effort: 'high' }))
  })

  it('takes the sent file off the composer', async () => {
    page = await mountWebchat({ overview, models: MODELS, turnFor: composerTurn })
    await vi.waitFor(() => select('Model'))
    await attach('notes.md', 'text/markdown', 'x')

    await page.send('read this')

    await vi.waitFor(() => expect(page!.container.querySelector('.claw-picked-file')).toBeNull())
  })

  it('names under a reply the model it ran on, not the instance model', async () => {
    // As a local SDK run does: no done of its own, the turn's usage names the picked model.
    const pickedTurn = (): TurnRunner => (_message, emit) => {
      emit({ type: 'text_delta', content: 'answered' })
      return Promise.resolve({
        ok: true,
        usage: { model: MODELS[1] ?? '', inputTokens: 10, outputTokens: 5, costUnpriced: true },
      })
    }
    page = await mountWebchat({ overview, models: MODELS, turnFor: pickedTurn })

    await page.send('hello')

    await vi.waitFor(() =>
      expect(page!.container.querySelector('.claw-turn-model')?.textContent).toBe(
        'gemini-2.5-flash',
      ),
    )
  })

  it('shows the context the last reply used of the model window', async () => {
    page = await mountWebchat({ overview, models: MODELS, turnFor: composerTurn })
    await vi.waitFor(() => select('Model'))

    await page.send('hello')

    await vi.waitFor(() =>
      expect(page!.container.querySelector('.claw-context')?.textContent).toBe('1.5k / 128k'),
    )
  })
})

/** The five permission modes (getloopscale/loopzero#77), as an owner's composer shows them. */
describe('the permission modes on the page', () => {
  const ownerOverview = (instancePermission: string) => () => ({
    ...overview(),
    composer: {
      ...overview().composer,
      permissions: ['default', 'read-only', 'ask', 'auto-review', 'full'],
      permission: 'default',
      instancePermission,
    },
  })
  const labels = () => [...select('Permission mode').options].map((option) => option.textContent)

  it('names each mode, and what the instance default is', async () => {
    page = await mountWebchat({ overview: ownerOverview('full') })
    await vi.waitFor(() => expect(labels()).toHaveLength(5))

    expect(labels()).toEqual([
      'Instance default (Full access)',
      'Read only',
      'Ask before commands',
      'Auto review',
      'Full access',
    ])
    expect(select('Permission mode').value).toBe('default')
  })

  it('sends the picked mode with the message', async () => {
    seen.length = 0
    page = await mountWebchat({ overview: ownerOverview('ask'), turnFor: composerTurn })
    await vi.waitFor(() => expect(labels()).toHaveLength(5))

    await choose('Permission mode', 'auto-review')
    await page.send('check the build')

    await vi.waitFor(() => expect(page!.posted).toHaveLength(1))
    expect(page.posted[0]).toMatchObject({ composer: { permission: 'auto-review' } })
  })
})
