import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  copySubscriptionLogin,
  keyCheckSkipReason,
  requireLiveModelKey,
  skipKeyCheck,
  skipOnSubscription,
} from './live/support/live-model.js'

/**
 * A live check that needs a provider key (a profiled instance, the recording proxy, speech,
 * embeddings, images) cannot run on a ChatGPT login. On a job that runs on the login and holds no
 * key it skips with the reason printed; on a key-based job that lost its key it still fails by name,
 * so a missing secret never reads as a pass.
 */
const SUBSCRIPTION = {
  LOOPCLAW_LIVE: '1',
  LOOPCLAW_MODEL: 'openai-chatgpt/gpt-5.6-luna',
  LOOPZERO_AUTH_HOME: '/run/login',
}
const KEYED = { LOOPCLAW_LIVE: '1', LOOPCLAW_MODEL: 'openrouter/openai/gpt-5-mini' }

describe('keyCheckSkipReason', () => {
  it('names the reason and the login when a subscription run holds no key', () => {
    expect(keyCheckSkipReason('the profile owns LOOPZERO_AUTH_HOME', SUBSCRIPTION)).toBe(
      'this check needs LOOPZERO_API_KEY or OPENROUTER_API_KEY (the profile owns LOOPZERO_AUTH_HOME), and this run is on a ChatGPT login (openai-chatgpt/gpt-5.6-luna) with none set',
    )
  })

  it('names only the variables the check reads', () => {
    expect(
      keyCheckSkipReason('embeddings run on OpenRouter', SUBSCRIPTION, ['OPENROUTER_API_KEY']),
    ).toBe(
      'this check needs OPENROUTER_API_KEY (embeddings run on OpenRouter), and this run is on a ChatGPT login (openai-chatgpt/gpt-5.6-luna) with none set',
    )
  })

  it('runs the check when a subscription run also holds the key it needs', () => {
    expect(keyCheckSkipReason('r', { ...SUBSCRIPTION, OPENROUTER_API_KEY: 'k' })).toBeUndefined()
    expect(
      keyCheckSkipReason('r', { ...SUBSCRIPTION, LOOPZERO_API_KEY: 'k' }, ['OPENROUTER_API_KEY']),
    ).toBe(
      'this check needs OPENROUTER_API_KEY (r), and this run is on a ChatGPT login (openai-chatgpt/gpt-5.6-luna) with none set',
    )
  })

  it('never skips a key-based run, which then fails by name without its key', () => {
    expect(keyCheckSkipReason('r', KEYED)).toBeUndefined()
    expect(() => requireLiveModelKey('r', KEYED)).toThrow(
      'LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY for this check: r',
    )
  })

  it('never skips a run that names no model, which then fails by name', () => {
    expect(keyCheckSkipReason('r', { LOOPCLAW_LIVE: '1' })).toBeUndefined()
  })
})

describe('skipKeyCheck', () => {
  it('prints the file and the reason once, and answers true, when the check skips', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(
        skipKeyCheck('usage.live.test.ts', 'a loopback proxy records requests', SUBSCRIPTION),
      ).toBe(true)
      expect(warn.mock.calls).toEqual([
        [
          `usage.live.test.ts skipped: ${keyCheckSkipReason('a loopback proxy records requests', SUBSCRIPTION)!}`,
        ],
      ])
    } finally {
      warn.mockRestore()
    }
  })

  it('prints nothing and answers false when the check runs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(skipKeyCheck('usage.live.test.ts', 'r', KEYED)).toBe(false)
      expect(
        skipKeyCheck('usage.live.test.ts', 'r', { ...SUBSCRIPTION, LOOPCLAW_LIVE: undefined }),
      ).toBe(false)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

/**
 * A check that needs something no ChatGPT login has (a priority tier, a second model of the same
 * provider) skips by name on a run on the login, and runs, failing as before, on a key-based run.
 */
describe('skipOnSubscription', () => {
  it('prints the file, the need and the login, and answers true, on a run on the login', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(
        skipOnSubscription(
          'conversation-settings-commands.live.test.ts (/fast tier)',
          'a provider with a priority tier',
          SUBSCRIPTION,
        ),
      ).toBe(true)
      expect(warn.mock.calls).toEqual([
        [
          'conversation-settings-commands.live.test.ts (/fast tier) skipped: this check needs a provider with a priority tier, and this run is on a ChatGPT login (openai-chatgpt/gpt-5.6-luna)',
        ],
      ])
    } finally {
      warn.mockRestore()
    }
  })

  it('answers false, printing nothing, on a key-based run or outside a live run', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(skipOnSubscription('f', 'n', KEYED)).toBe(false)
      expect(skipOnSubscription('f', 'n', { ...SUBSCRIPTION, LOOPCLAW_LIVE: undefined })).toBe(
        false,
      )
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

/**
 * A profiled instance reads its login from its own directory, so a live check copies the job's login
 * there. The job's copy has no refresh token; one that still holds it is refused, because a copy that
 * renewed it would spend it for every other holder.
 */
describe('copySubscriptionLogin', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  function source(login: unknown): { env: Record<string, string>; target: string } {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-login-copy-'))
    roots.push(root)
    const from = join(root, 'job')
    const raw = typeof login === 'string' ? login : JSON.stringify(login)
    mkdirSync(from, { mode: 0o700 })
    writeFileSync(join(from, 'auth.json'), raw, { mode: 0o600 })
    return { env: { LOOPZERO_AUTH_HOME: from }, target: join(root, 'profiles', 'p1') }
  }

  const LOGIN = {
    type: 'oauth',
    provider: 'openai',
    access: 'access-under-test',
    expires: 1,
    account_id: 'a',
  }

  it.skipIf(process.platform === 'win32')(
    'copies the login with the modes the SDK requires',
    () => {
      const { env, target } = source(LOGIN)
      copySubscriptionLogin(target, env)
      expect(JSON.parse(readFileSync(join(target, 'auth.json'), 'utf8'))).toEqual(LOGIN)
      expect(statSync(target).mode & 0o777).toBe(0o700)
      expect(statSync(join(target, 'auth.json')).mode & 0o777).toBe(0o600)
    },
  )

  it('refuses a login that holds its refresh token and writes nothing', () => {
    const { env, target } = source({ ...LOGIN, refresh: 'refresh-under-test' })
    expect(() => copySubscriptionLogin(target, env)).toThrow(
      /holds a refresh token; run node \.github\/actions\/chatgpt-login\/login\.mjs for-job/,
    )
    expect(existsSync(target)).toBe(false)
  })

  it('names a file that is not JSON without printing its content', () => {
    const { env, target } = source('not-json-content-under-test')
    expect(() => copySubscriptionLogin(target, env)).toThrow(/auth\.json is not a JSON login$/)
    try {
      copySubscriptionLogin(target, env)
    } catch (error) {
      expect(String(error)).not.toContain('not-json-content-under-test')
    }
  })
})
