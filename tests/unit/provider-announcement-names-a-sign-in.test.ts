import { beforeEach, describe, expect, it } from 'vitest'

import {
  resetProviderAnnouncements,
  resolveProvider,
} from '../../packages/loopzero/src/server/agent/provider-resolver.js'

/**
 * The boot line names where a provider's credential comes from. A provider that signs in with
 * OAuth (`openai-chatgpt`) reads no env var, but it still needs a credential: the line said "this
 * provider takes no credential", and the first turn then failed with "no ChatGPT credential found".
 */

const chatgptPlugin = {
  name: 'openai-chatgpt',
  version: '1.0.0',
  kind: 'model-provider',
  profile: {
    name: 'openai-chatgpt',
    envVars: [] as string[],
    baseUrl: 'https://chatgpt.com/backend-api/codex',
    authType: 'oauth_device_code',
  },
}

function lineFor(modelId: string, plugins?: unknown[]): string {
  const lines: string[] = []
  resolveProvider(modelId, { announce: (line) => lines.push(line), plugins })
  expect(lines).toHaveLength(1)
  return lines[0]
}

beforeEach(() => {
  resetProviderAnnouncements()
})

describe('the provider announcement', () => {
  it('says an OAuth provider reads a stored sign-in', () => {
    const line = lineFor('openai-chatgpt/gpt-5.4', [chatgptPlugin])

    expect(line).toContain('source=stored sign-in (oauth_device_code)')
    expect(line).not.toMatch(/takes no credential/)
  })

  it('still says a local provider takes no credential', () => {
    expect(lineFor('ollama/llama3.2')).toContain('source=none (this provider takes no credential)')
  })
})
