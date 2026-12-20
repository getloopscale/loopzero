import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCredential } from 'loopzero-sdk/auth'
import { parse } from 'yaml'

const ROOT = resolve(__dirname, '../..')

/**
 * The action's own step, run with bash as the runner would run it, against a temporary RUNNER_TEMP.
 * The rewrite it calls is the real `.github/actions/chatgpt-login/login.mjs`, so a login it accepts has to
 * have the shape `loopzero auth login openai` writes.
 */
describe('.github/actions/chatgpt-login', () => {
  const action = parse(
    readFileSync(resolve(ROOT, '.github/actions/chatgpt-login/action.yml'), 'utf8'),
  ) as { runs: { steps: { run?: string }[] } }
  const script = action.runs.steps[0]?.run ?? ''
  let temp: string

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'chatgpt-login-action-'))
  })
  afterEach(() => {
    rmSync(temp, { recursive: true, force: true })
  })

  /** A login in the shape `loopzero auth login openai` writes, through the SDK's own writer. */
  function login(): string {
    const home = join(temp, 'login-source')
    writeCredential(
      {
        type: 'oauth',
        provider: 'openai',
        access: 'access-under-test',
        refresh: 'refresh-under-test',
        expires: Date.now() + 100 * 3_600_000,
        account_id: 'account-under-test',
      },
      { home, dirName: '.loopzero', fileName: 'auth.json', homeEnvVar: 'LOOPZERO_AUTH_HOME' },
      { LOOPZERO_AUTH_HOME: home },
    )
    return readFileSync(join(home, 'auth.json'), 'utf8')
  }

  function run(authJson: string, loginFor: string) {
    const output = join(temp, 'github-output')
    writeFileSync(output, '')
    const result = spawnSync('/bin/bash', ['-e', '-c', script], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        CHATGPT_AUTH_JSON: authJson,
        LOGIN_FOR: loginFor,
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: output,
      },
    })
    return { ...result, output: readFileSync(output, 'utf8') }
  }

  const stored = () => readFileSync(join(temp, 'chatgpt', 'auth.json'), 'utf8')

  it('writes a login for tests with no refresh token, readable by the owner only', () => {
    const result = run(login(), 'tests')

    expect(result.status, result.stderr).toBe(0)
    expect(result.output).toBe(`dir=${join(temp, 'chatgpt')}\n`)
    expect(stored()).toContain('access-under-test')
    expect(stored()).not.toContain('refresh-under-test')
    expect(statSync(join(temp, 'chatgpt')).mode & 0o777).toBe(0o700)
    expect(statSync(join(temp, 'chatgpt', 'auth.json')).mode & 0o777).toBe(0o600)
  })

  it('keeps the refresh token for the renewal', () => {
    const result = run(login(), 'renewal')

    expect(result.status, result.stderr).toBe(0)
    expect(stored()).toContain('refresh-under-test')
  })

  it('fails by name when the secret is empty', () => {
    const result = run('', 'tests')

    expect(result.status).toBe(1)
    expect(result.stdout).toContain('::error::CHATGPT_AUTH_JSON is empty')
  })

  it('refuses a purpose it does not know', () => {
    const result = run(login(), 'test')

    expect(result.status).toBe(1)
    expect(result.stdout).toContain("::error::chatgpt-login: 'for' is 'test'")
  })
})
