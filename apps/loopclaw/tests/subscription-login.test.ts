import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'

import {
  CODEX_PROVIDER,
  resolveAgentCredential,
  type DeviceAuthProvider,
  type DeviceDeps,
  type OAuthTokens,
  type PromptHooks,
} from 'loopzero-agents/auth'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { loginCommand, logoutCommand, type LoginIo } from '../src/agent/login-command.js'
import {
  SUBSCRIPTION_PROVIDERS,
  subscriptionCredentialStore,
  subscriptionLogin,
} from '../src/agent/subscription-login.js'
import { runCli, type CliIo } from '../src/cli.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'

const ACCESS = 'access-token-never-printed'
const REFRESH = 'refresh-token-never-printed'
const EXPIRES = Date.UTC(2030, 0, 1)

/**
 * A device provider of the published `DeviceAuthProvider` shape whose OAuth method shows a code and
 * returns fixed tokens, as the ChatGPT device flow does once the person approves the code.
 */
function fakeProvider(prompts: Array<{ userCode: string; verificationUri: string }>): DeviceAuthProvider {
  const tokens: OAuthTokens = { access: ACCESS, refresh: REFRESH, expires: EXPIRES, accountId: 'acct-1' }
  return {
    name: 'openai',
    oauth: CODEX_PROVIDER.oauth,
    methods: [
      {
        label: 'fake device code',
        type: 'oauth',
        authorize: async (_deps: DeviceDeps, hooks: PromptHooks) => {
          const prompt = { userCode: 'ABCD-1234', verificationUri: 'https://auth.example/device' }
          prompts.push(prompt)
          hooks.onPrompt(prompt)
          return tokens
        },
      },
      { label: 'API key', type: 'api' },
    ],
  }
}

function captured(): { readonly stream: Writable; readonly text: () => string } {
  let text = ''
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString()
      done()
    },
  })
  return { stream, text: () => text }
}

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'loopclaw-login-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

function loginIo(prompts: Array<{ userCode: string; verificationUri: string }>, env: NodeJS.ProcessEnv = {}) {
  const stdout = captured()
  const io: LoginIo = {
    env: { XDG_CONFIG_HOME: join(home, 'config'), ...env },
    homeDir: home,
    stdout: stdout.stream,
    stderr: captured().stream,
    loginProviders: { openai: fakeProvider(prompts) },
  }
  return { io, stdout }
}

describe('loopclaw login', () => {
  it('offers the framework ChatGPT device login under openai', () => {
    expect(SUBSCRIPTION_PROVIDERS.openai).toBe(CODEX_PROVIDER)
  })

  it('shows the device code, then stores the login where the subscription route reads it', async () => {
    const prompts: Array<{ userCode: string; verificationUri: string }> = []
    const { io, stdout } = loginIo(prompts)

    expect(await loginCommand([], io)).toBe(0)

    expect(stdout.text()).toContain('open https://auth.example/device and enter the code ABCD-1234')
    expect(stdout.text()).not.toContain(ACCESS)
    expect(stdout.text()).not.toContain(REFRESH)
    const resolution = resolveAgentCredential({
      env: {},
      model: 'openai-chatgpt/gpt-5.5',
      store: subscriptionCredentialStore(home),
    })
    expect(resolution).toMatchObject({ kind: 'oauth', provider: 'openai', apiKey: ACCESS })
  })

  it("keeps a profile's login in the profile directory", async () => {
    const { io } = loginIo([], { LOOPCLAW_PROFILE: 'work' })

    expect(await loginCommand(['openai'], io)).toBe(0)

    expect(existsSync(join(home, '.loopzero', 'profiles', 'work', 'auth.json'))).toBe(true)
    expect(existsSync(join(home, '.loopzero', 'auth.json'))).toBe(false)
  })

  it('refuses to replace a stored credential without --force, before any device flow', async () => {
    mkdirSync(join(home, '.loopzero'), { recursive: true, mode: 0o700 })
    writeFileSync(join(home, '.loopzero', 'auth.json'), JSON.stringify({ provider: 'anthropic', api_key: 'sk-ant-x' }), { mode: 0o600 })
    const prompts: Array<{ userCode: string; verificationUri: string }> = []
    const { io } = loginIo(prompts)

    await expect(loginCommand([], io)).rejects.toThrow(/--force/)
    expect(prompts).toEqual([])
    expect(await loginCommand(['--force'], io)).toBe(0)
    expect(JSON.parse(readFileSync(join(home, '.loopzero', 'auth.json'), 'utf8'))).toMatchObject({ type: 'oauth' })
  })

  it('refuses a provider it has no subscription login for', async () => {
    await expect(
      subscriptionLogin({ provider: 'anthropic', homeDir: home, env: {}, overwrite: false, hooks: { onPrompt: () => {} } }),
    ).rejects.toBeInstanceOf(LoopClawConfigError)
  })

  it('reports the login without a token, and exit 3 when there is none', async () => {
    const before = loginIo([])
    expect(await loginCommand(['status'], before.io)).toBe(3)
    expect(before.stdout.text()).toContain('not logged in')

    await loginCommand([], loginIo([]).io)
    const after = loginIo([])
    expect(await loginCommand(['status'], after.io)).toBe(0)
    expect(after.stdout.text()).toContain('logged in to openai, account acct-1')
    expect(after.stdout.text()).toContain('2030-01-01T00:00:00.000Z')
    expect(after.stdout.text()).not.toContain(ACCESS)
  })
})

describe('loopclaw logout', () => {
  it('removes the stored login, and says so when there was none', async () => {
    await loginCommand([], loginIo([]).io)
    const first = loginIo([])
    expect(logoutCommand([], first.io)).toBe(0)
    expect(first.stdout.text()).toContain('logged out')
    expect(existsSync(join(home, '.loopzero', 'auth.json'))).toBe(false)

    const second = loginIo([])
    expect(logoutCommand([], second.io)).toBe(0)
    expect(second.stdout.text()).toContain('not logged in')
  })
})

describe('the login commands in the loopclaw command', () => {
  it('answers login status and logout, and refuses a stray flag as usage', async () => {
    const stdout = captured()
    const stderr = captured()
    const io = {
      env: { XDG_CONFIG_HOME: join(home, 'config') },
      homeDir: home,
      stdout: stdout.stream,
      stderr: stderr.stream,
    } as unknown as CliIo
    expect(await runCli(['login', 'status'], io)).toBe(3)
    expect(await runCli(['logout'], io)).toBe(0)
    expect(await runCli(['login', '--bogus'], io)).toBe(2)
    expect(stderr.text()).toContain('loopclaw login: expected')
  })
})
