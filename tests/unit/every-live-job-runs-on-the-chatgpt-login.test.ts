import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCredential } from 'loopzero-sdk/auth'
import { parse } from 'yaml'

import { DEFAULT_LIVE_MODEL } from '../../scripts/live-model.mjs'

/**
 * The live jobs ran on `secrets.OPENROUTER_API_KEY` until its monthly limit ran out (HTTP 403 until
 * 2027-01-01), and now run on the owner's ChatGPT login, the `CHATGPT_AUTH_JSON` organization secret
 * that `chatgpt-ci-login.yml` alone renews. Every live job writes it through
 * `.github/actions/chatgpt-login`, which strips its refresh token (`.github/actions/chatgpt-login/login.mjs
 * for-job`) before any test can see it, and hands the directory to its tests as `LOOPZERO_AUTH_HOME`.
 * The directory is under RUNNER_TEMP, which GitHub empties at the start and end of every hosted job.
 */
interface Step {
  id?: string
  name?: string
  uses?: string
  with?: Record<string, string>
  run?: string
  if?: string
  shell?: string
  env?: Record<string, string>
}

interface Job {
  env?: Record<string, string>
  uses?: string
  secrets?: unknown
  steps?: Step[]
}

interface Workflow {
  on: Record<string, unknown>
  jobs: Record<string, Job>
}

const ROOT = resolve(__dirname, '../..')
const raw = (file: string) => readFileSync(resolve(ROOT, '.github/workflows', file), 'utf8')
const workflow = (file: string) => parse(raw(file)) as Workflow

const AUTH_HOME = '${{ steps.chatgpt.outputs.dir }}'
const LOGIN_ACTION = './.github/actions/chatgpt-login'
const SECRET = '${{ secrets.CHATGPT_AUTH_JSON }}'
const LIVE_WORKFLOWS = ['live-model.yml', 'loopclaw-container.yml', 'loopclaw-daemon.yml']

/** Every job of the three live workflows that runs steps, by `<file> <job>`. */
const LIVE_JOBS: [string, Step[]][] = LIVE_WORKFLOWS.flatMap((file) =>
  Object.entries(workflow(file).jobs).flatMap(([name, job]) =>
    job.steps === undefined ? [] : [[`${file} ${name}`, job.steps] as [string, Step[]]],
  ),
)

const runs = (step: Step, fragment: string) => step.run?.includes(fragment) ?? false

/** The steps that reach a model: the preflight and every test run. */
function modelSteps(steps: Step[]): Step[] {
  return steps.filter(
    (step) =>
      runs(step, 'live-model-preflight.mjs') || /\bvitest run\b|\btest:live/.test(step.run ?? ''),
  )
}

describe('every live job', () => {
  it('is one of the four that run steps', () => {
    expect(LIVE_JOBS.map(([name]) => name)).toEqual([
      'live-model.yml live-model',
      'live-model.yml loopclaw-live',
      'loopclaw-container.yml loopclaw-container',
      'loopclaw-daemon.yml loopclaw-daemon',
    ])
  })

  it.each(LIVE_WORKFLOWS)('%s never names the OpenRouter key', (file) => {
    expect(raw(file)).not.toContain('OPENROUTER_API_KEY')
  })

  it.each(LIVE_JOBS)('%s writes the login once, through the action, for tests', (_name, steps) => {
    const login = steps.filter((step) => step.uses === LOGIN_ACTION)
    expect(login).toHaveLength(1)
    expect(login[0]?.id).toBe('chatgpt')
    // No `for`: the action's default, `tests`, strips the refresh token.
    expect(login[0]?.with).toEqual({ 'auth-json': SECRET })
  })

  it.each(LIVE_JOBS)('%s writes the login before any model step', (_name, steps) => {
    const login = steps.findIndex((step) => step.uses === LOGIN_ACTION)
    const reaching = modelSteps(steps).map((step) => steps.indexOf(step))
    expect(reaching.length).toBeGreaterThan(0)
    for (const index of reaching) expect(index).toBeGreaterThan(login)
  })

  it.each(LIVE_JOBS)(
    '%s hands the login directory, and no secret, to every model step',
    (_name, steps) => {
      for (const step of modelSteps(steps)) {
        expect(step.env?.LOOPZERO_AUTH_HOME, step.name).toBe(AUTH_HOME)
        expect(JSON.stringify(step.env ?? {}), step.name).not.toContain('secrets.')
      }
    },
  )

  // A renewal spends the single-use refresh token for every other holder: chatgpt-ci-login.yml alone renews.
  it.each(LIVE_WORKFLOWS)('%s never renews the login', (file) => {
    expect(raw(file)).not.toMatch(/chatgpt-login\/login\.mjs renew/)
  })

  it.each(LIVE_JOBS)('%s reads no secret in a run line', (_name, steps) => {
    for (const step of steps) expect(step.run ?? '').not.toMatch(/\$\{\{\s*secrets\./)
  })
})

describe('the called LoopClaw workflows', () => {
  it.each(['loopclaw-container.yml', 'loopclaw-daemon.yml'])(
    '%s declares the login as its one required secret',
    (file) => {
      const call = workflow(file).on.workflow_call as { secrets: unknown }
      expect(call.secrets).toEqual({ CHATGPT_AUTH_JSON: { required: true } })
    },
  )

  it.each(['loopclaw-container', 'loopclaw-daemon'])(
    'live-model.yml passes %s only the login',
    (job) => {
      expect(workflow('live-model.yml').jobs[job]?.secrets).toEqual({ CHATGPT_AUTH_JSON: SECRET })
    },
  )

  it.each([
    ['loopclaw-container.yml', 'loopclaw-container'],
    ['loopclaw-daemon.yml', 'loopclaw-daemon'],
  ])('%s runs the subscription model by default', (file, job) => {
    expect(workflow(file).jobs[job]?.env?.LOOPCLAW_MODEL).toBe(
      `\${{ vars.LIVE_MODEL || '${DEFAULT_LIVE_MODEL}' }}`,
    )
    expect(DEFAULT_LIVE_MODEL.startsWith('openai-chatgpt/')).toBe(true)
  })
})

describe('the renewer', () => {
  it('writes the whole login through the action, the only workflow that does', () => {
    const steps = Object.values(workflow('chatgpt-ci-login.yml').jobs).flatMap(
      (job) => job.steps ?? [],
    )
    const login = steps.filter((step) => step.uses === LOGIN_ACTION)
    expect(login).toHaveLength(1)
    expect(login[0]?.with).toEqual({ 'auth-json': SECRET, for: 'renewal' })
    for (const file of LIVE_WORKFLOWS) expect(raw(file)).not.toContain('for: renewal')
  })
})

/**
 * The action's own step, run with bash as the runner would run it, against a temporary RUNNER_TEMP.
 * The rewrite it calls is the real `.github/actions/chatgpt-login/login.mjs`, so a login it accepts has to
 * have the shape `loopzero auth login openai` writes.
 */
describe('.github/actions/chatgpt-login', () => {
  const action = parse(
    readFileSync(resolve(ROOT, '.github/actions/chatgpt-login/action.yml'), 'utf8'),
  ) as { inputs: Record<string, { default?: string }>; runs: { steps: Step[] } }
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

  it('defaults to the login for tests', () => {
    expect(action.inputs.for?.default).toBe('tests')
  })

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
