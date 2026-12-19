import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CODEX_PROVIDER,
  readStoredOAuth,
  type DeviceAuthProvider,
  type DeviceDeps,
  type OAuthTokens,
  type PromptHooks,
} from 'loopzero-agents/auth'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AUTH_LOGIN_PROVIDERS,
  CredentialAlreadyStoredError,
  UnknownAuthProviderError,
  authCredentialStore,
  authLoginCommand,
  authLogoutCommand,
  authStatusCommand,
} from '../src/cli/commands/auth.js'

/**
 * `loopzero auth login|status|logout`: a subscription sign-in through the SDK device flow, written to
 * the credential store `auth.dir` / `LOOPZERO_AUTH_HOME` / `~/.loopzero` resolves to, and never a
 * token on the terminal.
 */
const ACCESS = 'access-token-never-printed'
const REFRESH = 'refresh-token-never-printed'
const EXPIRES = Date.UTC(2030, 0, 1)

/** A provider of the published `DeviceAuthProvider` shape that shows a code and returns fixed tokens. */
function fakeOpenAi(): DeviceAuthProvider {
  const tokens: OAuthTokens = {
    access: ACCESS,
    refresh: REFRESH,
    expires: EXPIRES,
    accountId: 'acct-1',
  }
  return {
    name: 'openai',
    oauth: CODEX_PROVIDER.oauth,
    methods: [
      {
        label: 'fake device code',
        type: 'oauth',
        authorize: (_deps: DeviceDeps, hooks: PromptHooks) => {
          hooks.onPrompt({ userCode: 'ABCD-1234', verificationUri: 'https://auth.example/device' })
          return Promise.resolve(tokens)
        },
      },
    ],
  }
}

let home: string
let lines: string[]
const print = (line: string): void => {
  lines.push(line)
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lz-auth-'))
  lines = []
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('loopzero auth login', () => {
  it('offers the ChatGPT subscription device login as openai', () => {
    expect(AUTH_LOGIN_PROVIDERS.openai).toBe(CODEX_PROVIDER)
  })

  it('prints the verification URL and code, then stores the login without printing a token', async () => {
    const env = { LOOPZERO_AUTH_HOME: join(home, 'creds') }

    const result = await authLoginCommand({
      provider: 'openai',
      home,
      env,
      print,
      providers: { openai: fakeOpenAi() },
    })

    const output = lines.join('\n')
    expect(output).toContain('https://auth.example/device')
    expect(output).toContain('ABCD-1234')
    expect(output).not.toContain(ACCESS)
    expect(output).not.toContain(REFRESH)
    expect(result.path).toBe(join(home, 'creds', 'auth.json'))
    expect(readStoredOAuth(authCredentialStore(home), env)).toMatchObject({
      provider: 'openai',
      access: ACCESS,
    })
  })

  it('writes to ~/.loopzero/auth.json when nothing overrides the store', async () => {
    await authLoginCommand({
      provider: 'openai',
      home,
      env: {},
      print,
      providers: { openai: fakeOpenAi() },
    })

    expect(existsSync(join(home, '.loopzero', 'auth.json'))).toBe(true)
  })

  it('refuses an unknown provider with a typed error naming the supported ones', async () => {
    const attempt = authLoginCommand({ provider: 'nope', home, env: {}, print })

    await expect(attempt).rejects.toBeInstanceOf(UnknownAuthProviderError)
    await expect(attempt).rejects.toThrow(/"nope".*openai/)
  })

  it('refuses to replace a stored credential unless forced', async () => {
    const providers = { openai: fakeOpenAi() }
    await authLoginCommand({ provider: 'openai', home, env: {}, print, providers })

    await expect(
      authLoginCommand({ provider: 'openai', home, env: {}, print, providers }),
    ).rejects.toBeInstanceOf(CredentialAlreadyStoredError)
    await expect(
      authLoginCommand({ provider: 'openai', home, env: {}, print, providers, force: true }),
    ).resolves.toMatchObject({ provider: 'openai' })
  })
})

describe('loopzero auth status', () => {
  it('names the signed-in provider and the expiry, never the token', async () => {
    await authLoginCommand({
      provider: 'openai',
      home,
      env: {},
      print,
      providers: { openai: fakeOpenAi() },
    })
    lines = []

    const code = authStatusCommand({ home, env: {}, print, now: () => Date.UTC(2029, 0, 1) })

    const output = lines.join('\n')
    expect(code).toBe(0)
    expect(output).toContain('openai')
    expect(output).toContain(new Date(EXPIRES).toISOString())
    expect(output).not.toContain(ACCESS)
    expect(output).not.toContain(REFRESH)
  })

  it('says the access token expired once it has', async () => {
    await authLoginCommand({
      provider: 'openai',
      home,
      env: {},
      print,
      providers: { openai: fakeOpenAi() },
    })
    lines = []

    authStatusCommand({ home, env: {}, print, now: () => EXPIRES + 1 })

    expect(lines.join('\n')).toMatch(/expired/)
  })

  it('exits non-zero and names the store when nobody signed in', () => {
    const code = authStatusCommand({ home, env: {}, print, now: () => 0 })

    expect(code).toBe(1)
    expect(lines.join('\n')).toContain(join(home, '.loopzero', 'auth.json'))
  })
})

describe('loopzero auth logout', () => {
  it('removes the stored credential and says where it was', async () => {
    await authLoginCommand({
      provider: 'openai',
      home,
      env: {},
      print,
      providers: { openai: fakeOpenAi() },
    })

    authLogoutCommand({ home, env: {}, print })

    expect(existsSync(join(home, '.loopzero', 'auth.json'))).toBe(false)
    expect(lines.join('\n')).toContain('Signed out')
  })

  it('says so when there was nothing to remove', () => {
    authLogoutCommand({ home, env: {}, print })

    expect(lines.join('\n')).toContain('No credential')
  })
})
