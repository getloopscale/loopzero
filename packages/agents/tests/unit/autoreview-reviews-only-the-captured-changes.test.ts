import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LocalSandbox } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  AutoReviewError,
  captureReviewChanges,
  createAutoReviewTool,
  parseAutoReviewRequest,
  type AutoReviewModel,
  type AutoReviewResult,
} from '../../src/tools/auto-review.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function git(dir: string, ...args: string[]): string {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the test builds its repository with the git the sandbox will run
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
}

/** A repository with one commit on `main`: `calc.js` exporting `add`. */
function repository(): { dir: string; sandbox: LocalSandbox } {
  const dir = mkdtempSync(join(tmpdir(), 'autoreview-'))
  roots.push(dir)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@example.invalid')
  git(dir, 'config', 'user.name', 'Test')
  writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a + b\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'add')
  return { dir, sandbox: new LocalSandbox({ workDir: dir }) }
}

const answer = (report: Record<string, unknown>): string =>
  JSON.stringify({
    findings: [],
    overall_correctness: 'patch is correct',
    overall_explanation: 'Looks right.',
    overall_confidence: 0.8,
    review_completion: 'complete',
    ...report,
  })

const finding = (file: string, priority = 'P0') => ({
  title: 'Subtraction instead of addition',
  body: 'add now subtracts, so every caller gets the wrong sum.',
  priority,
  confidence: 0.9,
  category: 'bug',
  code_location: { file_path: file, line: 1 },
})

async function call(
  tool: ReturnType<typeof createAutoReviewTool>,
  input: Record<string, unknown>,
): Promise<AutoReviewResult> {
  return JSON.parse((await tool.handler(input)) as string) as AutoReviewResult
}

describe('captureReviewChanges', () => {
  it('captures staged, unstaged and untracked changes in local mode', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    git(dir, 'add', 'calc.js')
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a * b\n')
    writeFileSync(join(dir, 'notes.md'), 'new file\n')
    const capture = await captureReviewChanges(sandbox, { mode: 'local' })
    expect(capture.target).toEqual({ mode: 'local', files: ['calc.js', 'notes.md'] })
    const calc = capture.changes.find((file) => file.path === 'calc.js')!.diff
    expect(calc).toContain('# staged (index)')
    expect(calc).toContain('+export const add = (a, b) => a - b')
    expect(calc).toContain('# unstaged (working tree)')
    expect(calc).toContain('+export const add = (a, b) => a * b')
    expect(capture.changes.find((file) => file.path === 'notes.md')!.diff).toContain('+new file')
  })

  it('refuses an empty local capture without a base', async () => {
    const { sandbox } = repository()
    await expect(captureReviewChanges(sandbox, { mode: 'local' })).rejects.toMatchObject({
      reason: 'nothing_to_review',
    })
  })

  it('captures a branch from its merge base and leaves dirty work out', async () => {
    const { dir, sandbox } = repository()
    git(dir, 'switch', '-q', '-c', 'feature')
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    git(dir, 'commit', '-q', '-am', 'break add')
    writeFileSync(join(dir, 'dirty.txt'), 'not committed\n')
    const capture = await captureReviewChanges(sandbox, { mode: 'branch', base: 'main' })
    expect(capture.target).toEqual({ mode: 'branch', base: 'main', files: ['calc.js'] })
  })

  it('captures a root commit against the empty tree', async () => {
    const { dir, sandbox } = repository()
    const head = git(dir, 'rev-parse', 'HEAD').trim()
    const capture = await captureReviewChanges(sandbox, { mode: 'commit', commit: head })
    expect(capture.changes[0]!.diff).toContain('+export const add = (a, b) => a + b')
  })

  it('refuses auto mode on a clean tree whose HEAD is its base', async () => {
    const { sandbox } = repository()
    await expect(captureReviewChanges(sandbox, { mode: 'auto', base: 'main' })).rejects.toThrow(
      /nothing to review/,
    )
  })

  it('refuses a base that names no commit', async () => {
    const { sandbox } = repository()
    await expect(captureReviewChanges(sandbox, { mode: 'branch', base: 'nope' })).rejects.toThrow(
      /names no commit/,
    )
  })
})

describe('parseAutoReviewRequest', () => {
  it.each([
    [{ mode: 'everything' }, 'mode must be one of'],
    [{ base: '--output=/etc/passwd' }, 'plain git ref'],
    [{ base: 'main..evil' }, 'plain git ref'],
    [{ promptFiles: ['../secret'] }, 'inside the current repository'],
    [{ promptFiles: ['/etc/passwd'] }, 'inside the current repository'],
    [{ maxPriority: 'P9' }, 'maxPriority'],
    [{ model: 'other' }, 'unsupported argument "model"'],
  ])('refuses %j', (input, message) => {
    expect(() => parseAutoReviewRequest(input)).toThrow(AutoReviewError)
    expect(() => parseAutoReviewRequest(input)).toThrow(message)
  })
})

describe('the autoreview tool', () => {
  it('returns findings at the requested priority from a reviewer that sees only the changes', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const prompts: string[] = []
    const review: AutoReviewModel = async (prompt) => {
      prompts.push(prompt)
      return answer({ findings: [finding('calc.js')], overall_correctness: 'patch is incorrect' })
    }
    const result = await call(createAutoReviewTool({ sandbox, review }), { mode: 'local' })
    expect(result.status).toBe('findings')
    expect(result.report.findings).toHaveLength(1)
    expect(result.target.files).toEqual(['calc.js'])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('-export const add = (a, b) => a + b')
    expect(prompts[0]).toContain('["calc.js"]')
  })

  it('keeps less severe findings apart and reports the review as filtered, not clean', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a + b // sum\n')
    const review: AutoReviewModel = async () => answer({ findings: [finding('calc.js', 'P3')] })
    const result = await call(createAutoReviewTool({ sandbox, review }), {})
    expect(result.status).toBe('filtered')
    expect(result.report.findings).toEqual([])
    expect(result.report.priority_filtered_findings).toHaveLength(1)
  })

  it('reports scoped-clean only for a complete review with no finding', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => b + a\n')
    const result = await call(createAutoReviewTool({ sandbox, review: async () => answer({}) }), {
      mode: 'local',
    })
    expect(result.status).toBe('scoped-clean')
  })

  it('reports incomplete when the reviewer did not finish or names a file outside the scope', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const unfinished = await call(
      createAutoReviewTool({
        sandbox,
        review: async () => answer({ review_completion: 'incomplete' }),
      }),
      {},
    )
    expect(unfinished.status).toBe('incomplete')
    const outside = await call(
      createAutoReviewTool({
        sandbox,
        review: async () => answer({ findings: [finding('other.js')] }),
      }),
      {},
    )
    expect(outside.status).toBe('incomplete')
    expect(outside.report.scope_rejected_findings).toHaveLength(1)
  })

  it('fails as reviewer_unavailable on an answer outside the report format, never as clean', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const tool = createAutoReviewTool({ sandbox, review: async () => 'Looks fine to me!' })
    await expect(tool.handler({})).rejects.toMatchObject({ reason: 'reviewer_unavailable' })
  })

  it('asks the reviewer once more after an answer outside the report format', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const prompts: string[] = []
    const answers = [
      'Looks fine to me!',
      answer({ findings: [finding('calc.js')], overall_correctness: 'patch is incorrect' }),
    ]
    const review: AutoReviewModel = async (prompt) => (prompts.push(prompt), answers.shift()!)
    const result = await call(createAutoReviewTool({ sandbox, review }), {})
    expect(result.status).toBe('findings')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Your previous answer was rejected (')
  })

  it('asks once for the defects behind an incorrect verdict with no finding, and keeps a second empty verdict as incorrect', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const prompts: string[] = []
    const review: AutoReviewModel = async (prompt) => (
      prompts.push(prompt),
      answer({ overall_correctness: 'patch is incorrect' })
    )
    const result = await call(createAutoReviewTool({ sandbox, review }), {})
    expect(result.status).toBe('incorrect')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('judged the patch incorrect but listed no finding')
  })

  it('splits a large change into passes that each fit the prompt budget', async () => {
    const { dir, sandbox } = repository()
    for (const name of ['a.txt', 'b.txt', 'c.txt'])
      writeFileSync(join(dir, name), `${'x'.repeat(4000)}\n`)
    const prompts: string[] = []
    const review: AutoReviewModel = async (prompt) => (prompts.push(prompt), answer({}))
    const result = await call(createAutoReviewTool({ sandbox, review, maxPromptBytes: 8_000 }), {
      mode: 'local',
    })
    expect(result.passes).toBe(3)
    for (const prompt of prompts) expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(8_000)
  })

  it('refuses a plan larger than passes before any reviewer runs', async () => {
    const { dir, sandbox } = repository()
    for (const name of ['a.txt', 'b.txt']) writeFileSync(join(dir, name), `${'x'.repeat(4000)}\n`)
    let calls = 0
    const tool = createAutoReviewTool({
      sandbox,
      review: async () => (calls++, answer({})),
      maxPromptBytes: 8_000,
    })
    await expect(tool.handler({ mode: 'local', passes: 1 })).rejects.toThrow(/needs 2 passes/)
    expect(calls).toBe(0)
  })

  it('ends with timed_out when the whole-call budget runs out', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const slow: AutoReviewModel = (_prompt, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason as Error)),
      )
    const tool = createAutoReviewTool({ sandbox, review: slow })
    await expect(tool.handler({ timeoutSeconds: 1 })).rejects.toMatchObject({ reason: 'timed_out' })
  })

  it('passes guidance files read in the sandbox to the reviewer', async () => {
    const { dir, sandbox } = repository()
    writeFileSync(join(dir, 'REVIEW.md'), 'Money is always integer cents.\n')
    writeFileSync(join(dir, 'calc.js'), 'export const add = (a, b) => a - b\n')
    const prompts: string[] = []
    await call(
      createAutoReviewTool({
        sandbox,
        review: async (prompt) => (prompts.push(prompt), answer({})),
      }),
      { mode: 'local', promptFiles: ['REVIEW.md'] },
    )
    expect(prompts[0]).toContain('Money is always integer cents.')
  })
})
