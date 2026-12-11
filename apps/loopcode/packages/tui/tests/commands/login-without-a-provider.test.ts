/**
 * getloopscale/loopzero#70: a bare `/login` requested a ChatGPT device code from OpenAI before the
 * user had picked a provider.
 */
import { describe, expect, it, vi } from 'vitest'

import { handleLogin } from '../../src/commands/session-commands.js'

describe('/login with no provider', () => {
  it('lists every provider and starts nothing', () => {
    const setToast = vi.fn()
    const askForKey = vi.fn()
    const oauth = vi.fn(async () => ({ provider: 'openai' }) as never)

    handleLogin('', setToast, askForKey, { oauth })

    expect(oauth).not.toHaveBeenCalled()
    expect(askForKey).not.toHaveBeenCalled()
    const message = String(setToast.mock.calls.at(-1)?.[0]?.message)
    for (const provider of ['openrouter', 'anthropic', 'openai']) {
      expect(message).toContain(`/login ${provider}`)
    }
  })

  it('still starts the ChatGPT sign-in when openai is named', () => {
    const oauth = vi.fn(async () => ({ provider: 'openai' }) as never)

    handleLogin('openai', vi.fn(), vi.fn(), { oauth })

    expect(oauth).toHaveBeenCalledOnce()
  })

  it('asks for a key when a key-only provider is named', () => {
    const askForKey = vi.fn()
    const oauth = vi.fn()

    handleLogin('openrouter', vi.fn(), askForKey, { oauth: oauth as never })

    expect(askForKey).toHaveBeenCalledWith('openrouter')
    expect(oauth).not.toHaveBeenCalled()
  })
})
