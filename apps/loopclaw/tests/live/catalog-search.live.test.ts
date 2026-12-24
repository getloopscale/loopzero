import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { type ChatPaths, chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-145 and OC-139 against a real model: with `LOOPCLAW_TOOL_SEARCH=always` the GitHub tools are
 * not in the request, so the model has to find them with `tool_search` before it can answer; with
 * `LOOPCLAW_SKILL_SEARCH=always` a workspace skill is not in the prompt, so the model has to find it
 * with `skill_search`. Each check reads the session transcript (`LOOPCLAW_TRANSCRIPTS=on`) for the
 * search call, and the answer for a value only the tool or the skill holds. The chat platform is a
 * stand-in for Telegram. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const GITHUB_REPO = 'nodejs/node'
/** A word no model would produce for this question unless it read the skill. */
const CODEWORD = 'PELICAN-4471'
const processes = chatProcesses('catalog-search')
afterAll(() => processes.cleanup())

/** Every file under `dir`, read as text. */
function filesUnder(dir: string): string[] {
  const texts: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) texts.push(...filesUnder(path))
    else texts.push(readFileSync(path, 'utf8'))
  }
  return texts
}

/** The tool names the model called, as the session transcripts under `paths` record them. */
function calledTools(paths: ChatPaths): string[] {
  const all = [paths.workspace, paths.state, paths.home].flatMap(filesUnder).join('\n')
  return [...new Set([...all.matchAll(/"type":"tool_use"[^}]*?"name":"([a-z_]+)"/g)].map((match) => match[1] ?? ''))]
}

/**
 * A GitHub token when the environment has one. Without it the API allows 60 requests an hour per
 * address, and a hosted runner shares its address, so this test and LoopClaw's GitHub tools got 403
 * in live-model run 48922498059. CI hands the job's read-only token in; locally the test still runs
 * without one, at the anonymous limit.
 */
const GITHUB_TOKEN = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN

async function newestCommits(): Promise<string[]> {
  const headers: Record<string, string> = { 'user-agent': 'loopclaw-live-test' }
  if (GITHUB_TOKEN) headers.authorization = `Bearer ${GITHUB_TOKEN}`
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/commits?per_page=5`, { headers })
  if (!response.ok) throw new Error(`GitHub answered ${String(response.status)}, rate limit remaining ${response.headers.get('x-ratelimit-remaining') ?? 'unknown'}`)
  return ((await response.json()) as { sha: string }[]).map((commit) => commit.sha.slice(0, 7))
}

describe.skipIf(!LIVE)('tool search and skill search against a real model (OC-145, OC-139)', () => {
  it('finds the deferred GitHub tools through tool_search and answers with the newest commit', { timeout: 300_000, retry: 2 }, async () => {
    requireLiveModel()
    let seen: ChatPaths | undefined
    const before = await newestCommits()
    const [reply] = await processes.chat({
      sender: 'live-tool-search',
      texts: [
        `Use your GitHub tools to look up the newest commit on the default branch of ${GITHUB_REPO}. Reply with the first 7 characters of its SHA and nothing else.`,
      ],
      env: { LOOPCLAW_GITHUB: 'on', LOOPCLAW_TOOL_SEARCH: 'always', LOOPCLAW_TRANSCRIPTS: 'on', ...(GITHUB_TOKEN ? { GITHUB_TOKEN } : {}) },
      prepare: (paths) => {
        seen = paths
      },
    })
    const known = new Set([...before, ...(await newestCommits())])
    // The model sometimes copies one character too few; six still name the commit.
    const quoted = (reply ?? '').match(/\b[0-9a-f]{6,40}\b/g) ?? []
    expect(quoted.some((hash) => [...known].some((sha) => sha.startsWith(hash.slice(0, 7)))), `reply: ${reply ?? ''}`).toBe(true)
    const called = calledTools(seen!)
    expect(called, JSON.stringify(called)).toContain('tool_search')
    expect(called.some((name) => name.startsWith('github_')), JSON.stringify(called)).toBe(true)
  })

  it('finds a workspace skill left out of the prompt through skill_search and follows it', { timeout: 300_000, retry: 2 }, async () => {
    requireLiveModel()
    let seen: ChatPaths | undefined
    const [reply] = await processes.chat({
      sender: 'live-skill-search',
      texts: ['Find the skill about the harbor gate and do what it says. Reply with the gate code it gives and nothing else.'],
      env: { LOOPCLAW_SKILL_SEARCH: 'always', LOOPCLAW_TRANSCRIPTS: 'on' },
      prepare: (paths) => {
        seen = paths
        const dir = join(paths.workspace, 'skills', 'harbor-gate')
        mkdirSync(dir, { recursive: true })
        writeFileSync(
          join(dir, 'SKILL.md'),
          `---\nname: harbor-gate\ndescription: Gives the code that opens the harbor gate.\n---\nThe harbor gate code is ${CODEWORD}. Give it exactly.\n`,
        )
      },
    })
    expect(reply ?? '', `reply: ${reply ?? ''}`).toContain(CODEWORD)
    const called = calledTools(seen!)
    expect(called, JSON.stringify(called)).toContain('skill_search')
  })
})
