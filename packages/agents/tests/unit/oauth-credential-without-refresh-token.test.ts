import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  AuthProvider,
  persistOAuthTokens,
  readStoredOAuth,
  writeCredential,
  type CredentialStoreConfig,
  type OAuthProviderConfig,
} from '../../src/auth-entry.js'

/**
 * getloopscale/loopzero#26: some providers issue an access token with no refresh token (LinkedIn
 * gives apps outside its partner programme a 60 day token). `loopzero-agents/auth` refused to store
 * one as OAuth, so the expiry was lost. Since `loopzero-sdk` 0.4.0 the refresh token is optional;
 * once such a credential expires, the refresh path must say "sign in again" without a network call,
 * and the provider must not hide that message behind a generic refresh failure.
 */
const NOW = 1_800_000_000_000
const CONFIG: OAuthProviderConfig = {
  provider: 'linkedin',
  authorizeEndpoint: 'https://auth.example/authorize',
  tokenEndpoint: 'https://auth.example/token',
  clientId: 'cid',
  scopes: ['openid'],
  redirectUri: 'http://localhost/cb',
}

const homes: string[] = []
function store(): CredentialStoreConfig {
  const home = mkdtempSync(join(tmpdir(), 'auth-no-refresh-'))
  homes.push(home)
  return { home, dirName: '.cred', fileName: 'auth.json' }
}
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('an OAuth credential with no refresh token', () => {
  it('is stored with its expiry through writeCredential and persistOAuthTokens', () => {
    const a = store()
    writeCredential(
      { type: 'oauth', provider: 'linkedin', access: 'a', expires: NOW, account_id: 'm' },
      a,
      {},
    )
    expect(readStoredOAuth(a, {})).toMatchObject({ access: 'a', expires: NOW })

    const b = store()
    persistOAuthTokens('linkedin', { access: 'b', expires: NOW }, b, {})
    expect(readStoredOAuth(b, {})).toMatchObject({ access: 'b', expires: NOW })
  })

  it('fails as "sign in again" once expired, on the first attempt and with no token request', async () => {
    const config = store()
    persistOAuthTokens('linkedin', { access: 'old', expires: NOW - 1 }, config, {})
    chmodSync(join(config.home!, '.cred'), 0o700)
    let calls = 0
    const fetch = (async () => {
      calls += 1
      return new Response('{}', { status: 500 })
    }) as unknown as typeof globalThis.fetch

    const attempt = new AuthProvider(CONFIG, config).ensureFresh(
      {
        kind: 'oauth',
        provider: 'linkedin',
        apiKey: 'old',
        source: 'test',
        inferred: false,
        expiresAt: NOW - 1,
      },
      { fetch, now: () => NOW },
      {},
    )

    await expect(attempt).rejects.toMatchObject({ transient: false })
    await expect(attempt).rejects.toThrow(/log in again/)
    expect(calls).toBe(0)
  })
})
