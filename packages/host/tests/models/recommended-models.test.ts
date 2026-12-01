import { getModelInfo } from 'loopzero-sdk/models'
import { describe, expect, it } from 'vitest'

import {
  describeRecommendedModels,
  modelReference,
  RECOMMENDED_MODELS,
  RECOMMENDED_MODELS_CURATED_ON,
} from '../../src/models/index.js'

describe('RECOMMENDED_MODELS', () => {
  it.each(RECOMMENDED_MODELS.map((model) => [model.id]))(
    '%s is a model of the SDK catalog',
    (id) => {
      expect(getModelInfo(id)).toBeDefined()
    },
  )

  it('names each model once, as provider/model', () => {
    const ids = RECOMMENDED_MODELS.map((model) => model.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const model of RECOMMENDED_MODELS)
      expect(model.id).toBe(`${model.provider}/${model.model}`)
  })

  it('gives every model at least one purpose and a curation date', () => {
    expect(RECOMMENDED_MODELS_CURATED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    for (const model of RECOMMENDED_MODELS) expect(model.recommendedFor.length).toBeGreaterThan(0)
  })

  it('spells a model for the SDK directly or through OpenRouter', () => {
    const first = RECOMMENDED_MODELS[0]!
    expect(modelReference(first, 'direct')).toBe(first.id)
    expect(modelReference(first, 'openrouter')).toBe(`openrouter/${first.openrouter}`)
    expect(describeRecommendedModels('openrouter', 2)).toEqual([
      `openrouter/${first.openrouter}  ${first.label} (${first.recommendedFor.join(', ')})`,
      expect.stringMatching(/^openrouter\//),
    ])
  })
})
