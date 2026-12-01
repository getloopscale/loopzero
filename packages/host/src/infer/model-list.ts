import {
  modelReference,
  type ModelRoute,
  RECOMMENDED_MODELS,
  RECOMMENDED_MODELS_CURATED_ON,
} from '../models/recommended-models.js'

import type { InferCapability } from './infer-envelope.js'
import { rejectUnknownFlags } from './infer-envelope.js'

/**
 * `model list`: the recommended models, best first, each with the `reference` to pass as `--model`
 * on `route` and the day the list was curated. Reads no flag and calls no provider.
 */
export function modelListCapability(route: ModelRoute): InferCapability {
  return {
    id: 'model.list',
    description: 'the recommended models, best first',
    usage: '',
    run(args) {
      rejectUnknownFlags(args, [])
      return Promise.resolve({
        outputs: RECOMMENDED_MODELS.map((model) => ({
          reference: modelReference(model, route),
          provider: model.provider,
          id: model.id,
          label: model.label,
          recommendedFor: model.recommendedFor,
          curatedOn: RECOMMENDED_MODELS_CURATED_ON,
        })),
      })
    },
  }
}
