/**
 * The endpoint the resolver reports (and the startup line logs) must be the one the SDK dials
 * (getloopscale/loopzero#190). `loopzero-sdk` sends an `openai/` model to `OPENAI_API_BASE_URL`
 * and an `openrouter/` model to `OPENROUTER_API_BASE_URL` when they are set; the resolver kept
 * naming the providers' default hosts, so an operator reading the log looked at the wrong server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  resetProviderAnnouncements,
  resetProviderRegistry,
  resolveProvider,
} from '../../packages/loopzero/src/server/agent/provider-resolver.js'

const MANAGED = [
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_BASE_URL',
  'OPENROUTER_API_BASE_URL',
] as const

/** A made-up proxy login and query key, to check that neither reaches the log line. */
const FAKE_OVERRIDE = 'http://proxyuser:proxypass@127.0.0.1:9103/v1?api-key=querysecret' // trufflehog:ignore

describe('provider resolver: the reported endpoint follows the base URL override', () => {
  beforeEach(() => {
    for (const k of MANAGED) vi.stubEnv(k, undefined)
    resetProviderRegistry()
    resetProviderAnnouncements()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetProviderRegistry()
    resetProviderAnnouncements()
  })

  it.each([
    ['openai/gpt-4o-mini', 'OPENAI_API_KEY', 'OPENAI_API_BASE_URL', 'http://127.0.0.1:9101/v1'],
    [
      'openrouter/openai/gpt-4o-mini',
      'OPENROUTER_API_KEY',
      'OPENROUTER_API_BASE_URL',
      'http://127.0.0.1:9102/api/v1',
    ],
  ])('%s reports %s override in the resolution and the log line', (model, keyEnv, urlEnv, url) => {
    vi.stubEnv(keyEnv, 'sk-test-not-a-real-key')
    vi.stubEnv(urlEnv, url)
    const lines: string[] = []

    const resolved = resolveProvider(model, { announce: (line) => lines.push(line) })

    expect([resolved.baseUrl, lines.some((line) => line.endsWith(`baseUrl=${url}`))]).toEqual([
      url,
      true,
    ])
  })

  it('leaves the credentials of an override out of the log line', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-a-real-key')
    vi.stubEnv('OPENAI_API_BASE_URL', FAKE_OVERRIDE)
    const lines: string[] = []

    const resolved = resolveProvider('openai/gpt-4o-mini', { announce: (line) => lines.push(line) })

    expect([resolved.baseUrl, lines.join('\n').match(/baseUrl=\S+/)?.[0]]).toEqual([
      FAKE_OVERRIDE,
      'baseUrl=http://127.0.0.1:9103/v1',
    ])
  })

  it('names an override that is not a URL without echoing it', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-a-real-key')
    vi.stubEnv('OPENAI_API_BASE_URL', 'user:secret@not a url')
    const lines: string[] = []

    resolveProvider('openai/gpt-4o-mini', { announce: (line) => lines.push(line) })

    expect(lines.join('\n').match(/baseUrl=.*/)?.[0]).toBe(
      'baseUrl=(OPENAI_API_BASE_URL, not a URL)',
    )
  })

  it('keeps the default host when no override is set', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-a-real-key')

    expect(resolveProvider('openai/gpt-4o-mini', { announce: () => undefined }).baseUrl).toBe(
      'https://api.openai.com/v1',
    )
  })
})
