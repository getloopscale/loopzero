import { renderToString } from 'ink'
import { describe, expect, it } from 'vitest'

import { Banner } from './Banner.js'

/**
 * getloopscale/loopzero#164: the banner named the fixed label in `shared/agent.ts`, so it read
 * `gpt-4o-mini` while `LLM_MODEL` had the agent run another model. It names what it is given: the
 * model the agent reported for the latest reply (`src/shared/model-label.ts`).
 */
describe('Banner', () => {
  it('names the model it is given', () => {
    const out = renderToString(<Banner model="meta-llama/llama-3.3-70b-instruct:free" />)
    expect(out).toContain('meta-llama/llama-3.3-70b-instruct:free')
    expect(out).not.toContain('gpt-4o-mini')
  })

  it('names no model before a reply reported one', () => {
    expect(renderToString(<Banner />)).not.toContain('gpt-4o-mini')
  })
})
