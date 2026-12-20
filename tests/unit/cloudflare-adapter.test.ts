import { describe, it, expect } from 'vitest'
import { cloudflareAdapter } from '../../packages/loopzero/src/adapters/cloudflare.js'

describe('Cloudflare Adapter', () => {
  it('should have correct name', () => {
    expect(cloudflareAdapter.name).toBe('cloudflare')
  })
})
