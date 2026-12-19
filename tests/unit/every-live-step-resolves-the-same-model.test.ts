import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LIVE_MODEL as LOOPCODE_DEFAULT,
  liveCredentialNames as credentialNamesInLoopCode,
  resolveLiveModel as resolveInLoopCode,
  resolveSdkLiveModel as resolveSdkInLoopCode,
} from '../../apps/loopcode/packages/agent/tests/live/live-model.js'
import { DEFAULT_LIVE_MODEL as PREFLIGHT_DEFAULT } from '../../scripts/live-model-preflight.mjs'
import {
  DEFAULT_LIVE_MODEL,
  isSubscriptionModel,
  liveCredentialNames,
  resolveLiveModel,
  resolveSdkLiveModel,
} from '../../scripts/live-model.mjs'

/**
 * The live-model job sets one `LIVE_MODEL` for the preflight and both live steps (B-415, CX-3).
 * One variable is one model only if every reader resolves it the same way: the preflight trimmed
 * it and fell back to the default, while the live files sent `process.env.LIVE_MODEL ?? default`
 * verbatim, so a whitespace-only value reached the provider as a model id (review F-dom-1, plan
 * panel round 3). Every reader now goes through `resolveLiveModel`.
 */
const ROOT = resolve(__dirname, '../..')
const AGENTS_LIVE = join(ROOT, 'packages/agents/tests/live')
const LOOPCODE_PACKAGES = join(ROOT, 'apps/loopcode/packages')
const LOOPCODE_A2A_TEST = join(
  LOOPCODE_PACKAGES,
  'agent/tests/live/an-a2a-call-reaches-a-real-model.test.ts',
)

/**
 * Agents live files whose claim holds for one model family only, beside the reason. They run on
 * the model they name instead of the job's `LIVE_MODEL`, because the job's default would make the
 * claim pass or fail for a reason unrelated to it.
 */
const PINNED_MODEL_FILES = new Map([
  [
    'live-prompt-caching.test.ts',
    'B-412: explicit prompt caching is an Anthropic-family behaviour; the default live model ' +
      'caches implicitly, so it would report a cache read on any SDK',
  ],
])

/**
 * Live files that call no model at all: they drive a remote sandbox runtime (Crabbox, OpenShell)
 * and check its shell and file operations, so there is no model for the job to choose.
 */
const MODEL_FREE_FILES = new Set(['crabbox-sandbox.live.test.ts', 'openshell-sandbox.live.test.ts'])

function liveTests(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /\.test\.(ts|tsx|mjs)$/.test(name))
        .map((name) => join(dir, name))
    : []
}

const CASES: [Record<string, string | undefined>, string][] = [
  [{}, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '   ' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '\t\n ' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: 'anthropic/claude-x' }, 'anthropic/claude-x'],
  [{ LIVE_MODEL: '  anthropic/claude-x \n' }, 'anthropic/claude-x'],
]

describe('resolveLiveModel', () => {
  it.each(CASES)('resolves %j to %j', (env, model) => {
    expect(resolveLiveModel(env)).toBe(model)
  })

  // The OpenRouter key's monthly limit ran out on 2026-12-19, and the live jobs moved to the owner's
  // ChatGPT login; gpt-5.6-luna is a model that login answers (gpt-5.4 and gpt-5.5 do not).
  it('defaults to the ChatGPT subscription route', () => {
    expect(DEFAULT_LIVE_MODEL).toBe('openai-chatgpt/gpt-5.6-luna')
    expect(isSubscriptionModel(DEFAULT_LIVE_MODEL)).toBe(true)
  })

  it('is the default the preflight exports, and the one LoopCode restates', () => {
    expect(PREFLIGHT_DEFAULT).toBe(DEFAULT_LIVE_MODEL)
    expect(LOOPCODE_DEFAULT).toBe(DEFAULT_LIVE_MODEL)
  })

  // LoopCode reaches loopzero only through published entry points, so it restates the resolver
  // (D9, D11). Restated is only safe while it agrees, case for case.
  it.each(CASES)('agrees with LoopCode on %j', (env, model) => {
    expect(resolveInLoopCode(env)).toBe(model)
  })
})

describe('resolveSdkLiveModel', () => {
  it.each([
    [{}, DEFAULT_LIVE_MODEL],
    [{ LIVE_MODEL: ' openai-chatgpt/gpt-6-luna ' }, 'openai-chatgpt/gpt-6-luna'],
    [{ LIVE_MODEL: '  anthropic/claude-x ' }, 'openrouter/anthropic/claude-x'],
    [{ LIVE_MODEL: 'openrouter/anthropic/claude-x' }, 'openrouter/anthropic/claude-x'],
  ] as [Record<string, string | undefined>, string][])('resolves %j to %j', (env, model) => {
    expect(resolveSdkLiveModel(env)).toBe(model)
  })
})

/**
 * Which variables hold the credential of the job's model: the login's directory on the ChatGPT
 * route, the provider keys otherwise. The live-suite guards fail a required run with none of them
 * set, so a subscription job without its login is red by name, never skipped green.
 */
const KEY_NAMES = ['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY'] as const
const CREDENTIAL_CASES: [Record<string, string | undefined>, readonly string[]][] = [
  [{}, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: '  ' }, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: 'openai-chatgpt/gpt-6-luna' }, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: 'anthropic/claude-x' }, KEY_NAMES],
  [{ LIVE_MODEL: 'openrouter/openai-chatgpt/x' }, KEY_NAMES],
]

describe('liveCredentialNames', () => {
  it.each(CREDENTIAL_CASES)('names the credential of %j as %j', (env, names) => {
    expect(liveCredentialNames(env, KEY_NAMES)).toEqual(names)
  })

  it.each(CREDENTIAL_CASES)('agrees with LoopCode on %j', (env, names) => {
    expect(credentialNamesInLoopCode(env, KEY_NAMES)).toEqual(names)
  })
})

describe('LoopCode resolveSdkLiveModel', () => {
  it('routes an OpenRouter key through OpenRouter', () => {
    expect(resolveSdkInLoopCode('google/gemini-2.5-flash', 'OPENROUTER_API_KEY')).toBe(
      'openrouter/google/gemini-2.5-flash',
    )
    expect(resolveSdkInLoopCode('openrouter/x/y', 'OPENROUTER_API_KEY')).toBe('openrouter/x/y')
  })

  it('keeps the model for another provider key', () => {
    expect(resolveSdkInLoopCode('anthropic/claude-x', 'ANTHROPIC_API_KEY')).toBe(
      'anthropic/claude-x',
    )
  })
})

describe('the live files', () => {
  const agentsFiles = liveTests(AGENTS_LIVE)
  // Every live test of every LoopCode package, so a live file added later is checked without
  // anyone remembering to list it here (plan panel round 4).
  const loopcodeFiles = readdirSync(LOOPCODE_PACKAGES).flatMap((pkg) =>
    liveTests(join(LOOPCODE_PACKAGES, pkg, 'tests/live')),
  )

  // Any LIVE_MODEL token in the code, not one spelling of the read: a destructured
  // `const { LIVE_MODEL } = process.env` and `process.env?.LIVE_MODEL` are reads too (plan panel
  // round 6). Comments are stripped first, so a file may still explain the variable.
  it.each([...agentsFiles, ...loopcodeFiles])('%s never reads LIVE_MODEL itself', (file) => {
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    expect(code).not.toMatch(/\bLIVE_MODEL\b/)
  })

  const jobModelFiles = agentsFiles.filter(
    (file) => !PINNED_MODEL_FILES.has(basename(file)) && !MODEL_FREE_FILES.has(basename(file)),
  )

  it.each(jobModelFiles)('%s resolves its SDK-routed model through resolveSdkLiveModel', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(/const MODEL = resolveSdkLiveModel\(process\.env\)/)
  })

  // A file that picked its own key could run the subscription model with an OpenRouter key, or skip
  // green on a subscription job; one helper decides which credential the job's model runs on.
  it.each(jobModelFiles)('%s takes its credential from live-credential.ts', (file) => {
    const code = readFileSync(file, 'utf8')
    expect(code).toMatch(/import \{[^}]*\bliveApiKey\b[^}]*\} from '\.\/live-credential\.js'/)
    expect(code).toMatch(/describe\.skipIf\(!hasLiveCredential\(\)\)/)
    expect(code).not.toMatch(/process\.env\[\w+\]/)
  })

  it('resolves the LoopCode A2A model through resolveLiveModel', () => {
    expect(readFileSync(LOOPCODE_A2A_TEST, 'utf8')).toMatch(
      /const MODEL = resolveLiveModel\(process\.env\)/,
    )
  })

  // A pinned file still never reads LIVE_MODEL (the check above); it names its model as a literal,
  // so the one model it runs is visible in the file and not chosen by the job.
  it.each([...PINNED_MODEL_FILES.keys()])(
    '%s pins its model as a literal and does not resolve the job model',
    (name) => {
      const code = readFileSync(join(AGENTS_LIVE, name), 'utf8')
      expect(code).toMatch(/const MODEL = '[^']+'/)
      expect(code).not.toMatch(/resolveLiveModel/)
    },
  )

  it('covers the eight agents live files and the LoopCode A2A test', () => {
    expect(agentsFiles).toHaveLength(8)
    for (const name of MODEL_FREE_FILES)
      expect(agentsFiles.map((file) => basename(file))).toContain(name)
    expect(loopcodeFiles).toContain(LOOPCODE_A2A_TEST)
  })
})
