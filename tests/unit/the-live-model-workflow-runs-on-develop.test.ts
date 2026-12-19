import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { DEFAULT_LIVE_MODEL } from '../../scripts/live-model-preflight.mjs'

/**
 * No CI job reached a model: 0 of 12 workflows triggered on push to `develop`, and the live suite
 * skipped green with no key (B-415, OBJ-9). `live-model.yml` is that job. Each case below pins
 * one property whose regression would bring back a silent pass, a dropped push or a leaked key.
 */
interface Step {
  name?: string
  uses?: string
  run?: string
  shell?: string
  env?: Record<string, string>
  with?: Record<string, string>
}

interface Job {
  name?: string
  'timeout-minutes'?: number
  strategy?: { 'fail-fast'?: boolean; matrix: { shard: number[] } }
  needs?: string[]
  env?: Record<string, string>
  if?: string
  uses?: string
  secrets?: unknown
  steps: Step[]
}

interface Workflow {
  on: Record<string, unknown>
  permissions: unknown
  env?: Record<string, string>
  jobs: Record<string, Job>
}

const ROOT = resolve(__dirname, '../..')
const PATH = resolve(ROOT, '.github/workflows/live-model.yml')
const RAW = readFileSync(PATH, 'utf8')
const WORKFLOW = parse(RAW) as Workflow
const JOBS = Object.values(WORKFLOW.jobs)
// B-374: a second job, dispatch-only, calls the LoopClaw container workflow; every property below
// is pinned on the live-model job by name.
const JOB = WORKFLOW.jobs['live-model'] as Job
const STEPS = JOB.steps
// LoopClaw's live suite, sharded into its own job: it could not fit the live-model job's 10 minutes
// (run 48864397601 was cancelled 408 s into it).
const LOOPCLAW = WORKFLOW.jobs['loopclaw-live'] as Job
const LOOPCLAW_STEPS = LOOPCLAW.steps
const ALL_STEPS = [...STEPS, ...LOOPCLAW_STEPS]

function stepIndex(fragment: string): number {
  const index = STEPS.findIndex((step) => step.run?.includes(fragment) ?? false)
  expect(index, `a step whose run contains ${fragment}`).toBeGreaterThanOrEqual(0)
  return index
}

const SUITE = STEPS[stepIndex('./packages/agents --fail-if-no-match test:live')] as Step

const LOOPCODE = resolve(__dirname, '../../apps/loopcode')
const A2A_LIVE_TEST = 'packages/agent/tests/live/an-a2a-call-reaches-a-real-model.test.ts'

describe('live-model.yml', () => {
  it('runs on push to develop and on dispatch, and on no other trigger', () => {
    expect(Object.keys(WORKFLOW.on).sort((a, b) => a.localeCompare(b))).toEqual([
      'push',
      'workflow_dispatch',
    ])
    expect((WORKFLOW.on.push as { branches: string[] }).branches).toEqual(['develop'])
  })

  it('grants only contents read', () => {
    expect(WORKFLOW.permissions).toEqual({ contents: 'read' })
  })

  it('stops each job, and each LoopClaw shard, after 10 minutes', () => {
    expect(Object.keys(WORKFLOW.jobs).sort((a, b) => a.localeCompare(b))).toEqual([
      'live-model',
      'loopclaw-container',
      'loopclaw-daemon',
      'loopclaw-live',
    ])
    expect(JOBS).toHaveLength(4)
    expect(JOB['timeout-minutes']).toBe(10)
    expect(LOOPCLAW['timeout-minutes']).toBe(10)
  })

  it('runs the LoopClaw live suite in every shard of its matrix, on the same triggers', () => {
    const shards = LOOPCLAW.strategy?.matrix.shard ?? []
    expect(shards.length).toBeGreaterThan(1)
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, i) => i + 1))
    expect(LOOPCLAW.strategy?.['fail-fast']).toBe(false)
    expect(LOOPCLAW.if).toBe(JOB.if)
    const live = LOOPCLAW_STEPS.find((step) => step.run?.includes('--filter ./apps/loopclaw'))
    // Each shard runs the files the duration planner gives it (loopclaw-live-shards-run-every-file-once.test.ts).
    expect(live?.run).toContain(`loopclaw-live-shards.mjs "\${SHARD}" ${String(shards.length)}`)
    expect(live?.env?.SHARD).toBe('${{ matrix.shard }}')
    expect(live?.env?.LOOPCLAW_LIVE).toBe('1')
    expect(live?.shell).toBe('bash')
    expect(live?.run?.trim()).toMatch(/2>&1 \| node scripts\/redact-key-shapes\.mjs$/)
  })

  it('reaches the provider and builds LoopClaw before each shard runs its tests', () => {
    const at = (fragment: string) =>
      LOOPCLAW_STEPS.findIndex((step) => step.run?.includes(fragment) ?? false)
    expect(at('live-model-preflight.mjs')).toBeGreaterThanOrEqual(0)
    expect(at('live-model-preflight.mjs')).toBeLessThan(at('live-model-build.mjs loopclaw'))
    expect(at('live-model-build.mjs loopclaw')).toBeLessThan(at('test:live'))
  })

  // The login's own steps are pinned for every live job in every-live-job-runs-on-the-chatgpt-login.
  it('hands the ChatGPT login only through step env, once per job, and never the OpenRouter key', () => {
    // One login step in live-model and one in loopclaw-live, plus the one secret each called LoopClaw
    // workflow declares (#1395).
    expect(RAW.match(/secrets\.CHATGPT_AUTH_JSON/g)).toHaveLength(4)
    expect(RAW).not.toContain('OPENROUTER_API_KEY')
    for (const steps of [STEPS, LOOPCLAW_STEPS]) {
      const login = steps.filter((step) =>
        (step.with?.['auth-json'] ?? '').includes('secrets.CHATGPT_AUTH_JSON'),
      )
      expect(login).toHaveLength(1)
      expect(login[0]?.uses).toBe('./.github/actions/chatgpt-login')
      expect(JSON.stringify(steps.map((step) => step.env ?? {}))).not.toContain('secrets.')
    }
  })

  it('leaves no git credential in the checkout', () => {
    for (const steps of [STEPS, LOOPCLAW_STEPS]) {
      const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      expect(checkout?.with?.['persist-credentials']).toBe(false)
    }
  })

  it('runs the preflight before the build and the build before the suite', () => {
    const preflight = stepIndex('live-model-preflight.mjs')
    const build = stepIndex('live-model-build.mjs agents')
    const suite = stepIndex('test:live')
    expect(preflight).toBeLessThan(build)
    expect(build).toBeLessThan(suite)
  })

  it('requires a credential, the ChatGPT login, in the suite step', () => {
    expect(SUITE.env?.LOOPZERO_LIVE_REQUIRED).toBe('1')
    expect(SUITE.env?.LOOPZERO_AUTH_HOME).toBe('${{ steps.chatgpt.outputs.dir }}')
  })

  // A job cancelled at its time limit has to show which test it was in: the default reporter prints
  // a file only when it ends, and run 48984270656 lost 8 minutes of one file with no line.
  it('prints every live test with its time as it finishes', () => {
    const live = ALL_STEPS.filter((step) => /\btest:live(:files)?\b/.test(step.run ?? ''))
    expect(live).toHaveLength(3)
    for (const step of live) expect(step.run).toMatch(/\btest:live(:files)? --reporter=verbose\b/)
  })

  it('swallows no test failure', () => {
    for (const step of ALL_STEPS) expect(step.run ?? '').not.toMatch(/\|\|\s*(true|exit\s+0)\b/)
  })

  // ADR-0021: a job that handles a credential pins every action by commit, never a moving tag
  // (loop-code-review #67).
  // An action under ./.github/actions is this repository's own code at the checked-out commit, so it
  // is pinned by the checkout; the actions it runs in turn are held to the same rule.
  it('pins every action the key-bearing job uses to a 40-character commit', () => {
    const local = (uses: string) => uses.startsWith('./.github/actions/')
    const used = ALL_STEPS.flatMap((s) => (s.uses === undefined ? [] : [s.uses]))
    const nested = used.filter(local).flatMap((uses) => {
      const action = parse(readFileSync(resolve(ROOT, uses, 'action.yml'), 'utf8')) as {
        runs: { steps?: Step[] }
      }
      return (action.runs.steps ?? []).flatMap((s) => (s.uses === undefined ? [] : [s.uses]))
    })
    const unpinned = [...used.filter((uses) => !local(uses)), ...nested].filter(
      (uses) => !/@[0-9a-f]{40}$/.test(uses),
    )
    expect(used.filter(local).length).toBeGreaterThan(0)
    expect(unpinned).toEqual([])
    expect(RAW).not.toMatch(/ignore\[unpinned-uses\]/)
  })

  it('gives every push its own run, so no pending push is cancelled', () => {
    expect('concurrency' in WORKFLOW).toBe(false)
    expect('concurrency' in JOB).toBe(false)
    expect('concurrency' in LOOPCLAW).toBe(false)
  })

  it('pipes the suite output through the key-shape redactor under pipefail', () => {
    expect(SUITE.shell).toBe('bash')
    expect(SUITE.run?.trim()).toMatch(/2>&1 \| node scripts\/redact-key-shapes\.mjs$/)
  })

  // F-2f1674cd (B-407): the A2A real-model test ran only under `pnpm --filter loopcode test` in
  // ci.yml, which holds no provider key, so it skipped green on every push.
  it('runs the A2A real-model test after the build, with the login required and redacted', () => {
    const a2a = stepIndex('--filter ./apps/loopcode --fail-if-no-match test:live')
    expect(a2a).toBeGreaterThan(stepIndex('live-model-build.mjs agents'))
    const A2A_SUITE = STEPS[a2a] as Step
    expect(A2A_SUITE.env?.LOOPZERO_AUTH_HOME).toBe('${{ steps.chatgpt.outputs.dir }}')
    expect(A2A_SUITE.env?.LOOPZERO_LIVE_REQUIRED).toBe('1')
    expect(A2A_SUITE.shell).toBe('bash')
    expect(A2A_SUITE.run?.trim()).toMatch(/2>&1 \| node scripts\/redact-key-shapes\.mjs$/)
  })

  // A filter that matches no package makes pnpm print "No projects matched" and run nothing, so the
  // A2A step reported on a test that never ran once LoopCode's package was renamed to `lpzcode`
  // (run 48864397601). Every pnpm filter in this workflow must name a directory that holds a
  // package with the script it runs, and must fail when it matches nothing.
  it('runs every filtered pnpm script in a package directory that has it, failing on no match', () => {
    const filtered = ALL_STEPS.flatMap((step) => {
      const m = step.run?.match(/pnpm --filter (\S+)(.*?) (test:live|test)\b/)
      return m ? [{ target: m[1], flags: m[2], script: m[3] }] : []
    })
    expect(filtered.length).toBeGreaterThan(0)
    for (const { target, flags, script } of filtered) {
      expect(target, target).toMatch(/^\.\//)
      expect(flags, target).toContain('--fail-if-no-match')
      const pkg = JSON.parse(
        readFileSync(resolve(__dirname, '../..', target, 'package.json'), 'utf8'),
      ) as {
        scripts?: Record<string, string>
      }
      expect(pkg.scripts?.[script], `${target} ${script}`).toBeDefined()
    }
  })

  it('builds through the script in both live-model build steps, and no pnpm build line remains', () => {
    expect(ALL_STEPS.filter((step) => step.run?.includes('live-model-build.mjs'))).toHaveLength(2)
    expect(RAW).not.toMatch(/pnpm --filter .* build/)
  })

  it('points loopcode test:live at the A2A live test behind the provider-key guard', async () => {
    const pkg = JSON.parse(readFileSync(resolve(LOOPCODE, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts['test:live']).toBe('vitest run --config vitest.live.config.ts')
    const configPath = resolve(LOOPCODE, 'vitest.live.config.ts')
    expect(existsSync(configPath), configPath).toBe(true)
    const source = readFileSync(configPath, 'utf8')
    expect(source).toContain(`include: ['${A2A_LIVE_TEST}']`)
    expect(existsSync(resolve(LOOPCODE, A2A_LIVE_TEST))).toBe(true)
    expect(source).toContain(
      "import { assertProviderKeyWhenRequired, LIVE_KEY_NAMES } from 'loopzero-agents/testing'",
    )
    // On the subscription model the login's directory is the credential the guard requires.
    expect(source).toContain(
      'assertProviderKeyWhenRequired(process.env, { names: liveCredentialNames(process.env, LIVE_KEY_NAMES) })',
    )
  })

  // One workflow-level LIVE_MODEL feeds the preflights and the live steps of both jobs, and its
  // default is the preflight's own DEFAULT_LIVE_MODEL, so the default is spelled once and cannot
  // drift from the code (review F-arch-5, F-dom-1).
  it('feeds every step one model, defaulting to DEFAULT_LIVE_MODEL', () => {
    expect(WORKFLOW.env?.LIVE_MODEL).toBe(`\${{ vars.LIVE_MODEL || '${DEFAULT_LIVE_MODEL}' }}`)
    for (const job of [JOB, LOOPCLAW]) expect(job.env?.LIVE_MODEL).toBeUndefined()
    for (const step of ALL_STEPS) expect(step.env?.LIVE_MODEL).toBeUndefined()
    expect(RAW.split(DEFAULT_LIVE_MODEL)).toHaveLength(2)
  })
})
