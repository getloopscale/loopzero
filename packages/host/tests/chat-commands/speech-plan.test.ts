/** Fitting a spoken text to its limit, the speech personas, and the order speech providers are tried in. */
import { describe, expect, it } from 'vitest'

import {
  fitSpeechText,
  parseSpeechPersonas,
  planSpeech,
  type SpeechPersona,
  SpeechPlanError,
  speechSummaryPrompt,
} from '../../src/chat-commands/index.js'

const LONG = 'The harbor opens at dawn. '.repeat(20).trim()

describe('fitSpeechText', () => {
  it('keeps a text within the limit as it is, asking no model', async () => {
    const asked: string[] = []

    const fitted = await fitSpeechText('Short answer.', {
      limit: 100,
      summarize: true,
      summarizer: async (prompt) => {
        asked.push(prompt)
        return 'unused'
      },
    })

    expect(fitted).toEqual({ text: 'Short answer.', fitted: 'as_is' })
    expect(asked).toEqual([])
  })

  it('summarizes a longer text with the prompt that names the limit', async () => {
    const asked: string[] = []

    const fitted = await fitSpeechText(LONG, {
      limit: 120,
      summarize: true,
      summarizer: async (prompt) => {
        asked.push(prompt)
        return 'The harbor opens at dawn.'
      },
    })

    expect(fitted).toEqual({ text: 'The harbor opens at dawn.', fitted: 'summarized' })
    expect(asked).toEqual([speechSummaryPrompt(LONG, 120)])
    expect(asked[0]).toContain('approximately 120 characters')
  })

  it('cuts a longer text to the limit with an ellipsis when summaries are off', async () => {
    const fitted = await fitSpeechText(LONG, { limit: 100, summarize: false })

    expect(fitted.fitted).toBe('truncated')
    expect(fitted.text.length).toBeLessThanOrEqual(100)
    expect(fitted.text.endsWith('...')).toBe(true)
    expect(fitted).toMatchObject({ reason: 'summary off' })
  })

  it('falls back to the cut when the summary fails, saying why', async () => {
    class SummaryTimeout extends Error {
      override name = 'SummaryTimeout'
    }

    const fitted = await fitSpeechText(LONG, {
      limit: 100,
      summarize: true,
      summarizer: () => Promise.reject(new SummaryTimeout('slow')),
    })

    expect(fitted).toMatchObject({ fitted: 'truncated', reason: 'summary failed: SummaryTimeout' })
    expect(fitted.text.length).toBeLessThanOrEqual(100)
  })

  it('cuts a summary that still runs over the limit', async () => {
    const fitted = await fitSpeechText(LONG, {
      limit: 100,
      summarize: true,
      summarizer: async () => LONG,
    })

    expect(fitted).toMatchObject({ fitted: 'truncated', reason: 'summary over the limit' })
    expect(fitted.text.length).toBeLessThanOrEqual(100)
  })
})

describe('parseSpeechPersonas', () => {
  it('reads personas with their provider, fallback policy and bindings', () => {
    const personas = parseSpeechPersonas(
      JSON.stringify({
        narrator: {
          label: 'Narrator',
          provider: 'openai',
          voice: 'onyx',
          fallbackPolicy: 'fail',
          providers: { openai: { voice: 'onyx', model: 'gpt-4o-mini-tts' } },
        },
      }),
      'LOOPCLAW_TTS_PERSONAS',
    )

    expect(personas).toEqual([
      {
        id: 'narrator',
        label: 'Narrator',
        provider: 'openai',
        voice: 'onyx',
        fallbackPolicy: 'fail',
        providers: { openai: { voice: 'onyx', model: 'gpt-4o-mini-tts' } },
      },
    ])
  })

  it.each([
    ['not JSON', '{'],
    ['a list', '[]'],
    ['an uppercase id', '{"Narrator":{}}'],
    ['an unknown policy', '{"narrator":{"fallbackPolicy":"maybe"}}'],
    ['an unknown binding field', '{"narrator":{"providers":{"openai":{"speed":2}}}}'],
    ['an empty voice', '{"narrator":{"voice":""}}'],
  ])('refuses %s, naming the source', (_case, json) => {
    expect(() => parseSpeechPersonas(json, 'LOOPCLAW_TTS_PERSONAS')).toThrow(SpeechPlanError)
    expect(() => parseSpeechPersonas(json, 'LOOPCLAW_TTS_PERSONAS')).toThrow(
      /LOOPCLAW_TTS_PERSONAS/,
    )
  })
})

describe('planSpeech', () => {
  const persona = (fallbackPolicy: SpeechPersona['fallbackPolicy']): SpeechPersona => ({
    id: 'narrator',
    provider: 'openrouter',
    voice: 'shared-voice',
    ...(fallbackPolicy === undefined ? {} : { fallbackPolicy }),
    providers: { openrouter: { voice: 'af_heart', model: 'hexgrad/kokoro-82m' } },
  })

  it('tries the providers in the order they were set up when nothing else decides', () => {
    expect(planSpeech({ providers: ['openai', 'openrouter'] })).toEqual([
      { provider: 'openai' },
      { provider: 'openrouter' },
    ])
  })

  it('tries the chosen provider first, then the persona provider, then the rest', () => {
    const plan = planSpeech({
      providers: ['openai', 'openrouter', 'local'],
      preferred: 'local',
      persona: persona('provider-defaults'),
    })

    expect(plan.map((attempt) => attempt.provider)).toEqual(['local', 'openrouter', 'openai'])
  })

  it('passes over a chosen provider that is not set up', () => {
    expect(planSpeech({ providers: ['openai'], preferred: 'openrouter' })).toEqual([
      { provider: 'openai' },
    ])
  })

  it('speaks with the persona binding, and its own voice elsewhere under preserve-persona', () => {
    expect(
      planSpeech({ providers: ['openai', 'openrouter'], persona: persona(undefined) }),
    ).toEqual([
      { provider: 'openrouter', voice: 'af_heart', model: 'hexgrad/kokoro-82m' },
      { provider: 'openai', voice: 'shared-voice' },
    ])
  })

  it('uses the provider defaults where the persona has no binding under provider-defaults', () => {
    expect(
      planSpeech({ providers: ['openai', 'openrouter'], persona: persona('provider-defaults') }),
    ).toEqual([
      { provider: 'openrouter', voice: 'af_heart', model: 'hexgrad/kokoro-82m' },
      { provider: 'openai' },
    ])
  })

  it('skips a provider the persona has no binding for under fail, and refuses when none is left', () => {
    expect(planSpeech({ providers: ['openai', 'openrouter'], persona: persona('fail') })).toEqual([
      { provider: 'openrouter', voice: 'af_heart', model: 'hexgrad/kokoro-82m' },
    ])
    expect(() => planSpeech({ providers: ['openai'], persona: persona('fail') })).toThrow(
      expect.objectContaining({ code: 'no_provider' }),
    )
  })

  it('refuses a plan when no provider is set up', () => {
    expect(() => planSpeech({ providers: [] })).toThrow('no speech provider is set up')
  })
})
