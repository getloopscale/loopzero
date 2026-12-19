import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { writeCredential, type OAuthProviderConfig } from 'loopzero-sdk/auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  JOB_MIN_LEFT_MS,
  loginForJob,
  RENEW_WITHIN_MS,
  RENEWER_WORKFLOW,
  renewLogin,
} from '../../.github/actions/chatgpt-login/login.mjs'

/**
 * The live jobs run on one ChatGPT login whose refresh token is single use. One scheduled writer
 * renews it before it ends, and every job gets it without the refresh token, so parallel shards can
 * never rotate it out from under each other. Every case uses a temp store and an injected `fetch`.
 */
const NOW = Date.UTC(2026, 11, 19, 12)
const HOUR_MS = 3_600_000
const OAUTH: OAuthProviderConfig = {
  provider: 'openai',
  clientId: 'client-under-test',
  authorizeEndpoint: 'https://auth.test/oauth/authorize',
  tokenEndpoint: 'https://auth.test/oauth/token',
  scopes: ['openid', 'offline_access'],
  redirectUri: 'https://auth.test/callback',
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chatgpt-ci-login-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function storeLogin(expires: number): void {
  writeCredential(
    {
      type: 'oauth',
      provider: 'openai',
      access: 'old-access',
      refresh: 'old-refresh',
      expires,
      account_id: 'account-under-test',
      id_token: 'old-id-token',
    },
    { home: dir, dirName: '.loopzero', fileName: 'auth.json', homeEnvVar: 'LOOPZERO_AUTH_HOME' },
    { LOOPZERO_AUTH_HOME: dir },
  )
}

function storedFile(): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')) as Record<string, unknown>
  const entries = Object.values(parsed).filter((v) => typeof v === 'object' && v !== null)
  return (entries.length > 0 ? entries[0] : parsed) as Record<string, unknown>
}

/** A token endpoint that answers every refresh with a token lasting `lifetimeMs`. */
function tokenEndpoint(lifetimeMs: number) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json({
      access_token: 'new-access',
      refresh_token: 'new-refresh',
      expires_in: lifetimeMs / 1000,
    }),
  )
}

describe('the scheduled renewal', () => {
  it('renews a login with less than the renewal window left', async () => {
    storeLogin(NOW + RENEW_WITHIN_MS - HOUR_MS)
    const fetch = tokenEndpoint(240 * HOUR_MS)

    const result = await renewLogin(dir, {
      oauth: OAUTH,
      fetch: fetch as typeof globalThis.fetch,
      now: NOW,
    })

    expect(result).toEqual({ renewed: true, expires: NOW + 240 * HOUR_MS })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('grant_type=refresh_token')
    expect(storedFile()).toMatchObject({ access: 'new-access', refresh: 'new-refresh' })
  })

  it('leaves a login with more than the renewal window left alone', async () => {
    storeLogin(NOW + RENEW_WITHIN_MS + HOUR_MS)
    const fetch = tokenEndpoint(240 * HOUR_MS)

    const result = await renewLogin(dir, {
      oauth: OAUTH,
      fetch: fetch as typeof globalThis.fetch,
      now: NOW,
    })

    expect(result.renewed).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(storedFile()).toMatchObject({ access: 'old-access', refresh: 'old-refresh' })
  })

  it('renews a login far from its end when forced', async () => {
    storeLogin(NOW + 200 * HOUR_MS)
    const fetch = tokenEndpoint(240 * HOUR_MS)

    const result = await renewLogin(dir, {
      oauth: OAUTH,
      fetch: fetch as typeof globalThis.fetch,
      now: NOW,
      force: true,
    })

    expect(result.renewed).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('fails when the renewed login still ends within the window', async () => {
    storeLogin(NOW + HOUR_MS)
    const fetch = tokenEndpoint(2 * HOUR_MS)

    await expect(
      renewLogin(dir, { oauth: OAUTH, fetch: fetch as typeof globalThis.fetch, now: NOW }),
    ).rejects.toThrow(/renewed ChatGPT login ends in 2\.0 h/)
  })

  it('fails naming the store when no login is there', async () => {
    const fetch = tokenEndpoint(240 * HOUR_MS)

    await expect(
      renewLogin(dir, { oauth: OAUTH, fetch: fetch as typeof globalThis.fetch, now: NOW }),
    ).rejects.toThrow(/no ChatGPT login is stored at .*auth\.json/)
  })
})

describe('the login a live job gets', () => {
  it('has no refresh token, so the job can never rotate it', () => {
    storeLogin(NOW + 100 * HOUR_MS)

    loginForJob(dir, NOW)

    const stored = storedFile()
    expect(stored).toMatchObject({ access: 'old-access', account_id: 'account-under-test' })
    expect(stored).not.toHaveProperty('refresh')
    expect(stored).not.toHaveProperty('id_token')
  })

  it('is refused when it ends within a day, naming the renewer', () => {
    storeLogin(NOW + JOB_MIN_LEFT_MS - HOUR_MS)

    expect(() => loginForJob(dir, NOW)).toThrow(RENEWER_WORKFLOW)
  })
})
