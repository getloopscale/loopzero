import { describe, expect, it } from 'vitest'

import { createContextWindows, OPENROUTER_MODELS_URL } from '../src/webchat/context-windows.js'

/** The composer's context usage needs each model's window (getloopscale/loopzero#56). */

const catalog = (asked: string[]) =>
  ((url: string) => {
    asked.push(String(url))
    return Promise.resolve(
      Response.json({ data: [{ id: 'openai/gpt-4o-mini', context_length: 128000 }] }),
    )
  }) as unknown as typeof fetch

describe('context windows', () => {
  it("reads an OpenRouter model's window from OpenRouter's list", async () => {
    const asked: string[] = []
    const windows = createContextWindows({ fetch: catalog(asked), write: () => undefined })

    expect(await windows(['openrouter/openai/gpt-4o-mini', 'openrouter/unknown/x'])).toEqual({
      'openrouter/openai/gpt-4o-mini': 128000,
    })
    expect(asked).toEqual([OPENROUTER_MODELS_URL])
  })

  it('reads the list once while it is fresh', async () => {
    const asked: string[] = []
    const windows = createContextWindows({ fetch: catalog(asked), write: () => undefined })

    await windows(['openrouter/openai/gpt-4o-mini'])
    await windows(['openrouter/openai/gpt-4o-mini'])

    expect(asked).toHaveLength(1)
  })

  it('asks nothing for a model of another provider', async () => {
    const asked: string[] = []

    expect(
      await createContextWindows({ fetch: catalog(asked), write: () => undefined })([
        'anthropic/claude',
      ]),
    ).toEqual({})
    expect(asked).toEqual([])
  })

  it('says so and goes without the windows when the list cannot be read', async () => {
    const lines: string[] = []
    const down = (() =>
      Promise.resolve(new Response('no', { status: 503 }))) as unknown as typeof fetch

    expect(
      await createContextWindows({ fetch: down, write: (line) => lines.push(line) })([
        'openrouter/a/b',
      ]),
    ).toEqual({})
    expect(lines.join('\n')).toContain('HTTP 503')
  })
})
